#!/usr/bin/env node
//
// Cria uma conta de demonstração e a preenche com 80 títulos reais, buscados
// do AniList. Serve para ter uma conta apresentável sem cadastrar tudo na mão.
//
//   node seed-demo.js <usuario> <senha>
//
// Escreve no banco que o .env apontar (DATABASE_URL para o Supabase). Se a
// conta já existir, ela é substituída junto com as listas dela.
//
// Só traz obras sem marcação adulta e sem o gênero Ecchi, para a conta poder
// ser aberta em uma apresentação sem sustos.

require('dotenv').config();

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const [usuario, senha] = process.argv.slice(2);

if (!usuario || !senha) {
  console.error('uso: node seed-demo.js <usuario> <senha>');
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL não definida. Crie o .env com a connection string do Supabase.');
  process.exit(1);
}

const QTD_ANIME   = 50;
const QTD_LEITURA = 30;

const local = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL);
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: local ? false : { rejectUnauthorized: false },
});

// ── Utilidades ────────────────────────────────────────────────

const DIA = 86400000;

// Gerador determinístico: rodar duas vezes produz a mesma conta, o que ajuda
// a repetir a demonstração sem surpresas.
let semente = 20261130;
const aleatorio = () => {
  semente = (semente * 1103515245 + 12345) % 2147483648;
  return semente / 2147483648;
};
const inteiro = (min, max) => min + Math.floor(aleatorio() * (max - min + 1));
const escolher = lista => lista[inteiro(0, lista.length - 1)];

async function anilist(query, variables) {
  const res = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`AniList respondeu ${res.status}`);
  const json = await res.json();
  if (json.errors) throw new Error(json.errors[0]?.message);
  return json.data;
}

// ── Busca dos títulos ─────────────────────────────────────────

const CAMPOS_COMUNS = `
  idMal title { romaji english } coverImage { large }
  averageScore description(asHtml: false) genres startDate { year } status`;

async function buscarAnimes(quantos) {
  const out = [];
  for (let pagina = 1; out.length < quantos && pagina <= 4; pagina++) {
    const d = await anilist(`
      query ($page: Int) {
        Page(page: $page, perPage: 50) {
          media(type: ANIME, sort: POPULARITY_DESC, isAdult: false,
                genre_not_in: ["Ecchi", "Hentai"]) {
            ${CAMPOS_COMUNS}
            episodes duration
            studios(isMain: true) { nodes { name } }
          }
        }
      }`, { page: pagina });

    for (const m of d.Page.media) {
      if (!m.idMal || !m.coverImage?.large || !m.episodes) continue;
      out.push({
        malId: m.idMal,
        title: m.title.english || m.title.romaji,
        image: m.coverImage.large,
        synopsis: (m.description || '').replace(/<[^>]*>/g, ''),
        genres: m.genres || [],
        duration: m.duration || 24,
        studio: m.studios?.nodes?.[0]?.name || '',
        year: m.startDate?.year || null,
        totalEpisodes: m.episodes,
        malScore: m.averageScore ? +(m.averageScore / 10).toFixed(2) : 0,
      });
      if (out.length >= quantos) break;
    }
  }
  return out;
}

// Cobre as cinco abas de categoria da página de leituras, para nenhuma
// aparecer vazia durante a apresentação.
const PAISES = [
  { country: 'JP', kind: 'MANGA',    format: 'MANGA',    quantos: 12 },
  { country: 'KR', kind: 'MANHWA',   format: 'MANGA',    quantos: 8 },
  { country: 'CN', kind: 'MANHUA',   format: 'MANGA',    quantos: 4 },
  { country: 'JP', kind: 'NOVEL',    format: 'NOVEL',    quantos: 4 },
  { country: 'JP', kind: 'ONE_SHOT', format: 'ONE_SHOT', quantos: 2 },
];

async function buscarLeituras() {
  const out = [];
  for (const grupo of PAISES) {
    const d = await anilist(`
      query ($country: CountryCode, $format: MediaFormat) {
        Page(perPage: 30) {
          media(type: MANGA, countryOfOrigin: $country, format: $format,
                sort: POPULARITY_DESC, isAdult: false,
                genre_not_in: ["Ecchi", "Hentai"]) {
            ${CAMPOS_COMUNS}
            chapters volumes countryOfOrigin
            staff(perPage: 2) { edges { role node { name { full } } } }
          }
        }
      }`, { country: grupo.country, format: grupo.format });

    let pegos = 0;
    for (const m of d.Page.media) {
      if (!m.idMal || !m.coverImage?.large) continue;
      out.push({
        malId: m.idMal,
        title: m.title.english || m.title.romaji,
        image: m.coverImage.large,
        format: grupo.format,
        kind: grupo.kind,
        country: m.countryOfOrigin || grupo.country,
        synopsis: (m.description || '').replace(/<[^>]*>/g, ''),
        genres: m.genres || [],
        author: m.staff?.edges?.find(e => /story/i.test(e.role || ''))?.node?.name?.full
             || m.staff?.edges?.[0]?.node?.name?.full || '',
        year: m.startDate?.year || null,
        malScore: m.averageScore ? +(m.averageScore / 10).toFixed(2) : 0,
        totalChapters: m.chapters || 0,
        totalVolumes: m.volumes || 0,
      });
      if (++pegos >= grupo.quantos) break;
    }
  }
  return out;
}

// ── Montagem das listas ───────────────────────────────────────

// Proporção pensada para a tela de estatísticas não ficar vazia nem uniforme.
// É aplicada a cada lista separadamente, senão a menor delas acabaria sem
// alguns status e as abas correspondentes apareceriam zeradas.
const PROPORCAO = [
  ['watching', 0.22], ['completed', 0.42], ['plan_to_watch', 0.18],
  ['on_hold', 0.11], ['dropped', 0.07],
];

function statusesPara(n) {
  const out = [];
  for (const [st, p] of PROPORCAO) out.push(...Array(Math.max(1, Math.round(n * p))).fill(st));
  while (out.length < n) out.push('completed');
  out.length = n;
  // Embaralha para a lista não aparecer agrupada por status
  for (let i = out.length - 1; i > 0; i--) {
    const j = inteiro(0, i);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const notasCategoria = (nota, chaves) =>
  Object.fromEntries(chaves.map(c => [c, Math.max(1, Math.min(10, nota + inteiro(-1, 1)))]));

function montarAnime(obra, status, agora) {
  const avaliado = status === 'completed' || status === 'watching' || status === 'dropped';
  const nota = avaliado ? inteiro(6, 10) : 0;

  const total = obra.totalEpisodes;
  const epWatched =
      status === 'completed' ? total
    : status === 'watching'  ? inteiro(1, Math.max(1, total - 1))
    : status === 'on_hold'   ? inteiro(1, Math.max(1, Math.floor(total / 2)))
    : status === 'dropped'   ? inteiro(1, Math.max(1, Math.floor(total / 3)))
    : 0;

  // Espalha os episódios pelos últimos seis meses para o gráfico de atividade
  // mensal ter o que mostrar em vez de um pico só.
  const episodeLog = [];
  const inicio = agora - inteiro(60, 180) * DIA;
  for (let n = 1; n <= Math.min(epWatched, 60); n++) {
    episodeLog.push({ num: n, watchedAt: inicio + Math.floor((n / Math.max(1, epWatched)) * (agora - inicio)) });
  }

  const adicionado = agora - inteiro(5, 220) * DIA;
  return {
    malId: obra.malId,
    title: obra.title,
    image: obra.image,
    synopsis: obra.synopsis,
    synopsisPt: '',
    genres: obra.genres,
    duration: obra.duration,
    studio: obra.studio,
    year: obra.year,
    isAdult: false,
    totalEpisodes: total,
    malScore: obra.malScore,
    status,
    userScore: nota,
    epWatched,
    notes: avaliado && aleatorio() < 0.25 ? escolher(NOTAS) : '',
    scores: avaliado ? notasCategoria(nota, ['story', 'animation', 'characters', 'soundtrack']) : {},
    episodeLog,
    addedAt: adicionado,
    updatedAt: adicionado + inteiro(0, 30) * DIA,
  };
}

function montarLeitura(obra, status, agora) {
  const avaliado = status === 'completed' || status === 'watching' || status === 'dropped';
  const nota = avaliado ? inteiro(6, 10) : 0;

  const total = obra.totalChapters;
  const lidos =
      status === 'completed' && total ? total
    : status === 'plan_to_watch'      ? 0
    : total                           ? inteiro(1, Math.max(1, total - 1))
    : inteiro(5, 120);

  const adicionado = agora - inteiro(5, 200) * DIA;
  return {
    malId: obra.malId,
    title: obra.title,
    image: obra.image,
    format: obra.format,
    kind: obra.kind,
    country: obra.country,
    isAdult: false,
    synopsis: obra.synopsis,
    synopsisPt: '',
    genres: obra.genres,
    author: obra.author,
    year: obra.year,
    malScore: obra.malScore,
    totalChapters: total,
    totalVolumes: obra.totalVolumes,
    status,
    userScore: nota,
    chaptersRead: lidos,
    volumesRead: obra.totalVolumes ? Math.min(obra.totalVolumes, Math.ceil(lidos / 9)) : 0,
    notes: avaliado && aleatorio() < 0.2 ? escolher(NOTAS) : '',
    scores: avaliado ? notasCategoria(nota, ['story', 'art', 'characters']) : {},
    addedAt: adicionado,
    updatedAt: adicionado + inteiro(0, 30) * DIA,
  };
}

const NOTAS = [
  'Melhor do que eu esperava.',
  'Começo lento, mas vale a pena.',
  'Recomendado pelo pessoal da turma.',
  'Preciso rever com calma.',
  'A trilha sonora carrega.',
  'Parei no meio, retomar depois.',
];

// ── Gravação ──────────────────────────────────────────────────

async function gravar(userId, tabela, entradas) {
  const agora = Date.now();
  for (const e of entradas) {
    await pool.query(
      `INSERT INTO ${tabela} (user_id, mal_id, data, updated_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (user_id, mal_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`,
      [userId, e.malId, JSON.stringify(e), e.updatedAt || agora],
    );
  }
}

(async () => {
  console.log('buscando títulos no AniList…');
  const [animes, leituras] = await Promise.all([buscarAnimes(QTD_ANIME), buscarLeituras()]);
  console.log(`  ${animes.length} animes e ${leituras.length} obras de leitura`);

  if (animes.length + leituras.length < 70) {
    console.error('a API devolveu títulos de menos; tente de novo em alguns minutos');
    process.exit(1);
  }

  const agora = Date.now();
  const stAnime   = statusesPara(animes.length);
  const stLeitura = statusesPara(leituras.length);
  const listaAnime   = animes.map((o, i) => montarAnime(o, stAnime[i], agora));
  const listaLeitura = leituras.map((o, i) => montarLeitura(o, stLeitura[i], agora));

  // Conta: se já existir, as listas antigas saem junto
  const existente = await pool.query('SELECT id FROM users WHERE LOWER(username)=LOWER($1)', [usuario]);
  let userId;
  if (existente.rows[0]) {
    userId = existente.rows[0].id;
    await pool.query('DELETE FROM lists   WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM reading WHERE user_id=$1', [userId]);
    await pool.query('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash(senha, 10), userId]);
    console.log(`conta "${usuario}" já existia: listas limpas e senha atualizada`);
  } else {
    userId = crypto.randomUUID();
    await pool.query(
      'INSERT INTO users (id, username, password_hash, created_at, hide_adult) VALUES ($1,$2,$3,$4,1)',
      [userId, usuario, await bcrypt.hash(senha, 10), agora - 240 * DIA],
    );
    console.log(`conta "${usuario}" criada`);
  }

  await gravar(userId, 'lists', listaAnime);
  await gravar(userId, 'reading', listaLeitura);

  const porStatus = {};
  [...listaAnime, ...listaLeitura].forEach(e => { porStatus[e.status] = (porStatus[e.status] || 0) + 1; });

  console.log(`\npronto: ${listaAnime.length} animes + ${listaLeitura.length} leituras = ${listaAnime.length + listaLeitura.length} títulos`);
  console.log('por status:', porStatus);
  console.log('\nentre no app com o usuário e a senha que você passou.');
  await pool.end();
})().catch(async err => {
  console.error('falhou:', err.message);
  await pool.end().catch(() => {});
  process.exit(1);
});
