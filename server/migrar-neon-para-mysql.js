// Migração dos dados do Estratégias: Neon (Postgres) → MySQL da Hostinger.
//
// Lê do Neon pela DATABASE_URL e grava no MySQL pelas variáveis MYSQL_*.
// Nunca apaga nem altera nada no Neon.
//
//   node server/migrar-neon-para-mysql.js inventario   → conta as linhas de cada tabela nos dois bancos
//   node server/migrar-neon-para-mysql.js backup       → salva um JSON completo do Neon em backups/
//   node server/migrar-neon-para-mysql.js copiar       → cria as tabelas est_* e copia (pode rodar de novo:
//                                                       atualiza o que mudou, mantendo os mesmos ids)
//   node server/migrar-neon-para-mysql.js conferir     → compara linha a linha os dois bancos

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import pg from 'pg';
import mysql from 'mysql2/promise';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PREFIX = process.env.MYSQL_TABLE_PREFIX ?? 'est_';
// Ordem respeita as chaves estrangeiras.
const TABLES = ['users', 'strategies', 'strategy_access', 'password_resets', 'briefings'];

function need(...keys) {
  const missing = keys.filter((k) => !process.env[k]);
  if (missing.length) {
    console.error(`Faltam variáveis de ambiente: ${missing.join(', ')}`);
    process.exit(1);
  }
}

async function openNeon() {
  need('DATABASE_URL');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: /sslmode=disable/.test(process.env.DATABASE_URL || '') ? false : { rejectUnauthorized: false } });
  await client.connect();
  return client;
}

async function openMysql() {
  need('MYSQL_HOST', 'MYSQL_DATABASE', 'MYSQL_USER', 'MYSQL_PASSWORD');
  const conn = await mysql.createConnection({
    host: process.env.MYSQL_HOST,
    port: Number(process.env.MYSQL_PORT || 3306),
    database: process.env.MYSQL_DATABASE,
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD,
    charset: 'utf8mb4',
    timezone: 'Z',
    multipleStatements: true,
  });
  await conn.query("SET time_zone = '+00:00'");
  return conn;
}

async function neonColumns(neon, table) {
  const r = await neon.query(
    `SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position`,
    [table]
  );
  return r.rows.map((x) => x.column_name);
}

async function neonTables(neon) {
  const r = await neon.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`);
  return r.rows.map((x) => x.table_name);
}

// Normaliza um valor para comparar os dois bancos.
function norm(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'string') {
    const t = v.trim();
    if (t.startsWith('{') || t.startsWith('[')) {
      try { return JSON.stringify(JSON.parse(t)); } catch { /* texto comum */ }
    }
  }
  return v;
}

function rowHash(row, cols) {
  return crypto.createHash('sha256').update(JSON.stringify(cols.map((c) => norm(row[c])))).digest('hex');
}

async function inventario() {
  const neon = await openNeon();
  const extras = (await neonTables(neon)).filter((t) => !TABLES.includes(t));
  let my = null;
  try { my = await openMysql(); } catch (e) { console.warn(`MySQL indisponível: ${e.message}`); }
  console.log('tabela               neon   mysql');
  for (const t of TABLES) {
    const n = (await neon.query(`SELECT COUNT(*)::int AS n FROM ${t}`)).rows[0].n;
    let m = '-';
    if (my) {
      try { m = (await my.query(`SELECT COUNT(*) AS n FROM ${PREFIX}${t}`))[0][0].n; } catch { m = 'não existe'; }
    }
    console.log(`${t.padEnd(20)} ${String(n).padStart(5)}   ${m}`);
  }
  if (extras.length) console.log(`\nATENÇÃO: o Neon tem outras tabelas fora do plano: ${extras.join(', ')}`);
  await neon.end();
  if (my) await my.end();
}

async function backup() {
  const neon = await openNeon();
  const out = {};
  for (const t of await neonTables(neon)) {
    out[t] = (await neon.query(`SELECT * FROM ${t} ORDER BY 1`)).rows;
  }
  const dir = path.resolve(__dirname, '..', 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `neon-estrategias-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`Backup salvo em ${file}`);
  for (const [t, rows] of Object.entries(out)) console.log(`  ${t}: ${rows.length} linhas`);
  await neon.end();
}

async function copiar() {
  const neon = await openNeon();
  const my = await openMysql();
  await my.query(fs.readFileSync(path.join(__dirname, 'mysql-schema.sql'), 'utf8'));

  for (const t of TABLES) {
    const cols = await neonColumns(neon, t);
    const rows = (await neon.query(`SELECT * FROM ${t} ORDER BY id`)).rows;
    const sql =
      `INSERT INTO ${PREFIX}${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) ` +
      `ON DUPLICATE KEY UPDATE ${cols.filter((c) => c !== 'id').map((c) => `${c} = VALUES(${c})`).join(', ')}`;
    await my.beginTransaction();
    try {
      for (const r of rows) {
        await my.query(sql, cols.map((c) => (r[c] !== null && typeof r[c] === 'object' && !(r[c] instanceof Date) ? JSON.stringify(r[c]) : r[c])));
      }
      await my.commit();
    } catch (e) {
      await my.rollback();
      throw e;
    }
    // Próximo id novo continua depois do maior id copiado.
    const max = (await my.query(`SELECT COALESCE(MAX(id), 0) AS m FROM ${PREFIX}${t}`))[0][0].m;
    await my.query(`ALTER TABLE ${PREFIX}${t} AUTO_INCREMENT = ${Number(max) + 1}`);
    console.log(`${t}: ${rows.length} linhas copiadas`);
  }
  await neon.end();
  await my.end();
}

async function conferir() {
  const neon = await openNeon();
  const my = await openMysql();
  let ok = true;
  for (const t of TABLES) {
    const cols = await neonColumns(neon, t);
    const a = (await neon.query(`SELECT * FROM ${t} ORDER BY id`)).rows;
    const [b] = await my.query(`SELECT ${cols.join(', ')} FROM ${PREFIX}${t} ORDER BY id`);
    const bById = new Map(b.map((r) => [r.id, r]));
    const diffs = [];
    for (const r of a) {
      const o = bById.get(r.id);
      if (!o) diffs.push(`id ${r.id} falta no MySQL`);
      else if (rowHash(r, cols) !== rowHash(o, cols)) {
        const cs = cols.filter((c) => JSON.stringify(norm(r[c])) !== JSON.stringify(norm(o[c])));
        diffs.push(`id ${r.id} difere em ${cs.join(', ')}`);
      }
    }
    if (b.length > a.length) diffs.push(`MySQL tem ${b.length - a.length} linha(s) a mais`);
    console.log(`${t}: neon ${a.length}, mysql ${b.length} ${diffs.length ? 'DIFERENTE' : 'OK'}`);
    diffs.slice(0, 10).forEach((d) => console.log(`   - ${d}`));
    if (diffs.length) ok = false;
  }
  await neon.end();
  await my.end();
  console.log(ok ? '\nTudo igual.' : '\nHá diferenças: não troque a conexão ainda.');
  process.exit(ok ? 0 : 2);
}

const cmd = process.argv[2];
const acoes = { inventario, backup, copiar, conferir };
if (!acoes[cmd]) {
  console.error('Uso: node server/migrar-neon-para-mysql.js <inventario|backup|copiar|conferir>');
  process.exit(1);
}
await acoes[cmd]();
