import mysql from 'mysql2/promise';

let pool = null;

export function createPool(config) {
  pool = mysql.createPool({
    host: config.DB_HOST,
    port: config.DB_PORT,
    user: config.DB_USER,
    password: config.DB_PASSWORD,
    database: config.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    namedPlaceholders: false,
    timezone: 'Z',
  });
  return pool;
}

export function getPool() {
  if (!pool) {
    throw new Error('Database pool has not been initialized');
  }
  return pool;
}

export async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export async function query(sql, params = []) {
  const [rows] = await getPool().execute(sql, params);
  return rows;
}

export async function withTransaction(work, { maxDeadlockRetries = 2 } = {}) {
  let attempt = 0;

  while (true) {
    const connection = await getPool().getConnection();
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        // Preserve original transaction failure if rollback also fails
      }

      const isDeadlock = error?.code === 'ER_LOCK_DEADLOCK' || error?.errno === 1213;
      if (isDeadlock && attempt < maxDeadlockRetries) {
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, 15 + Math.floor(Math.random() * 25)));
        continue;
      }
      throw error;
    } finally {
      connection.release();
    }
  }
}
