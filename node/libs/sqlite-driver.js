import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { createBetterSqlite3Like } from './better-sqlite3-wasm-compat.js';
import { attachFile, inspectDatabase, openFile } from './sqlite-tools.js';

export function createSqliteDriver(wasmBinary, inspect, projectFile) {
    let Database;
    function SqliteDriver(...args) {
        if (!Database) throw new Error('Database not initialized');
        return new Database(...args);
    }

    const options = { print: console.debug, printErr: console.error };
    // OPFS warning is expected, see https://sqlite.org/forum/forumpost/6549a274f04ab0b4
    globalThis.sqlite3ApiConfig = {
        warn: message => message?.includes('OPFS sqlite3_vfs') ? console.debug(message) : console.warn(message),
    };
    if (wasmBinary !== undefined) {
        options.wasmBinary = wasmBinary;
        // Emscripten resolves the WASM filename before checking for supplied bytes.
        options.locateFile = filename => filename;
        globalThis.sqlite3ApiConfig.disable = { vfs: { opfs: true, 'opfs-vfs': true, 'opfs-sahpool': true } };
    }

    // Keep the constructor available synchronously for require('better-sqlite3').prototype.
    SqliteDriver.initialized = sqlite3InitModule(options).then(sqlite3 => {
        delete globalThis.sqlite3ApiConfig;
        const Base = createBetterSqlite3Like(sqlite3, { filename: ':memory:' }).Database;
        SqliteDriver.openFile = (bytes, port) => openFile(sqlite3, bytes, port);
        Database = !inspect && !projectFile ? Base : class extends Base {
            #disconnect;
            #flush;
            constructor(filename = ':memory:', options = {}) {
                const file = projectFile?.(options.filename ?? filename);
                super(filename, file ? { ...options, filename: ':memory:' } : options);
                try {
                    if (file) this.#flush = attachFile(sqlite3, this._db, file);
                    if (inspect) this.#disconnect = inspectDatabase(sqlite3, this._db, inspect(file?.name ?? this._db.filename));
                } catch (error) {
                    super.close();
                    throw error;
                }
            }
            close() {
                this.#flush?.();
                this.#flush = undefined;
                this.#disconnect?.();
                this.#disconnect = undefined;
                super.close();
            }
        };
        return Database;
    });
    return SqliteDriver;
}
