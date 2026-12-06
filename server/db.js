// Conexão com o banco, com dois motores possíveis:
//
//   DB_DRIVER=mysql    → MySQL da Hostinger (MYSQL_HOST, MYSQL_PORT, MYSQL_DATABASE, MYSQL_USER, MYSQL_PASSWORD)
//   (qualquer outro)   → Postgres do Neon (DATABASE_URL), o comportamento antigo
//
// O código das rotas escreve SQL no estilo Postgres ($1, $2…) com os nomes de tabela
// curtos (users, strategies…). No MySQL este módulo:
//   - troca $n por ? (repetindo o parâmetro quando o mesmo $n aparece duas vezes);
//   - acrescenta o prefixo de tabela (padrão "est_") para não colidir com as tabelas do ERP;
//   - traduz "INSERT … ON CONFLICT DO NOTHING" para "INSERT IGNORE …";
//   - devolve sempre { rows, rowCount, insertId }, como o pg.
// RETURNING e json_agg não são traduzidos: as rotas não os usam mais.

import dotenv from 'dotenv';

dotenv.config();

export const TABLES = ['users', 'strategies', 'strategy_access', 'password_resets', 'briefings'];

export const dialect = (process.env.DB_DRIVER || '').toLowerCase() === 'mysql' ? 'mysql' : 'pg';
export const tablePrefix = dialect === 'mysql' ? (process.env.MYSQL_TABLE_PREFIX ?? 'est_') : '';

const tableRe = new RegExp(
  `\\b(FROM|JOIN|INTO|UPDATE|TABLE(?:\\s+IF\\s+(?:NOT\\s+)?EXISTS)?|REFERENCES)(\\s+)(${TABLES.join('|')})\\b`,
  'gi'
);

/** Converte SQL no estilo Postgres para MySQL. Exportado para teste. */
export function toMysql(sql, params = [], prefix = tablePrefix) {
  let text = sql.replace(tableRe, (_m, kw, sp, name) => `${kw}${sp}${prefix}${name}`);

  if (/\bON\s+CONFLICT\b[^;]*?\bDO\s+NOTHING\b/i.test(text)) {
    text = text
      .replace(/\bON\s+CONFLICT\b(\s*\([^)]*\))?\s*DO\s+NOTHING\b/i, '')
      .replace(/\bINSERT\s+INTO\b/i, 'INSERT IGNORE INTO');
  }
  if (/\bRETURNING\b|\bjson_agg\b|\bON\s+CONFLICT\b/i.test(text)) {
    throw new Error('SQL com recurso só do Postgres (RETURNING, json_agg ou ON CONFLICT DO UPDATE): reescreva a consulta.');
  }

  const ordered = [];
  text = text.replace(/\$(\d+)/g, (_m, n) => {
    ordered.push(params[Number(n) - 1]);
    return '?';
  });
  return { text, params: ordered };
}

function parseJsonColumns(row) {
  // MariaDB guarda JSON como texto: devolve objeto, como o JSONB do Postgres.
  if (row && typeof row.data === 'string') {
    const s = row.data.trim();
    if (s.startsWith('{') || s.startsWith('[')) {
      try { row.data = JSON.parse(s); } catch { /* mantém texto */ }
    }
  }
  return row;
}

async function createPool() {
  if (dialect === 'mysql') {
    const mysql = (await import('mysql2/promise')).default;
    const missing = ['MYSQL_HOST', 'MYSQL_DATABASE', 'MYSQL_USER', 'MYSQL_PASSWORD'].filter((k) => !process.env[k]);
    if (missing.length) throw new Error(`Variáveis de ambiente faltando para o MySQL: ${missing.join(', ')}`);
    const raw = mysql.createPool({
      host: process.env.MYSQL_HOST,
      port: Number(process.env.MYSQL_PORT || 3306),
      database: process.env.MYSQL_DATABASE,
      user: process.env.MYSQL_USER,
      password: process.env.MYSQL_PASSWORD,
      waitForConnections: true,
      connectionLimit: 5,
      charset: 'utf8mb4',
      timezone: 'Z',
      dateStrings: false,
      // BOOLEAN do MySQL é TINYINT(1): devolve true/false, como o Postgres.
      typeCast(field, next) {
        if (field.type === 'TINY' && field.length === 1) {
          const v = field.string();
          return v === null ? null : v === '1';
        }
        return next();
      },
    });
    // Datas sempre em UTC, como o TIMESTAMPTZ do Neon (NOW() e as datas gravadas pelo JS batem).
    raw.pool.on('connection', (conn) => conn.query("SET time_zone = '+00:00'"));

    const run = async (conn, sql, params) => {
      const q = toMysql(sql, params);
      const [result] = await conn.query(q.text, q.params);
      if (Array.isArray(result)) {
        return { rows: result.map(parseJsonColumns), rowCount: result.length, insertId: null };
      }
      return { rows: [], rowCount: result.affectedRows, insertId: result.insertId || null };
    };

    return {
      query: (sql, params) => run(raw, sql, params),
      async connect() {
        const conn = await raw.getConnection();
        return {
          query: (sql, params) => {
            const t = String(sql).trim().toUpperCase();
            if (t === 'BEGIN') return conn.beginTransaction().then(() => ({ rows: [], rowCount: 0 }));
            if (t === 'COMMIT') return conn.commit().then(() => ({ rows: [], rowCount: 0 }));
            if (t === 'ROLLBACK') return conn.rollback().then(() => ({ rows: [], rowCount: 0 }));
            return run(conn, sql, params);
          },
          release: () => conn.release(),
        };
      },
      end: () => raw.end(),
    };
  }

  const pg = (await import('pg')).default;
  const raw = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: /sslmode=disable/.test(process.env.DATABASE_URL || '') ? false : { rejectUnauthorized: false },
  });
  raw.on('error', (err) => console.error('Erro inesperado no pool PostgreSQL:', err));
  return {
    query: async (sql, params) => {
      const r = await raw.query(sql, params);
      return { rows: r.rows, rowCount: r.rowCount, insertId: null };
    },
    connect: () => raw.connect(),
    end: () => raw.end(),
  };
}

export const pool = await createPool();

/**
 * INSERT que devolve a linha criada nos dois bancos.
 * No Postgres usa RETURNING *; no MySQL lê de volta pelo insertId.
 */
export async function insertReturning(table, values, db = pool) {
  const cols = Object.keys(values);
  const marks = cols.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${marks})`;
  const params = cols.map((c) => values[c]);
  if (dialect === 'pg') {
    const r = await db.query(`${sql} RETURNING *`, params);
    return r.rows[0];
  }
  const r = await db.query(sql, params);
  const back = await db.query(`SELECT * FROM ${table} WHERE id = $1`, [r.insertId]);
  return back.rows[0];
}
