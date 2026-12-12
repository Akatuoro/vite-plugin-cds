import { createSqliteDriver } from './sqlite-driver.js';

globalThis.sqlite ??= createSqliteDriver();
const Database = globalThis.sqlite;
export default Database;
export { Database };
export { Database as 'module.exports' };
