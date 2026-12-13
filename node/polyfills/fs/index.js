import path from '../path.js';

function error(code, syscall, file) {
  return Object.assign(new Error(`${code}: ${syscall} '${file}'`), { code, syscall, path: file });
}

let utf8, encoder;
const encode = value => (encoder ??= new TextEncoder()).encode(value);
const constants = { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1 };

export class InMemoryFS {
  #descriptors = new Map();
  #nextDescriptor = 3;
  #metadata = new Map();
  #nextIno = 1;
  revision = 0;

  constructor() {
    this.cwd = '/home';
    this.files = Object.create(null);
    this.directories = new Set(['/', '/home']);
    this.symlinks = Object.create(null);
    this.modes = Object.create(null);
    this.constants = constants;
    for (const name of Object.getOwnPropertyNames(InMemoryFS.prototype)) {
      if (name === 'constructor') continue;
      this[name] = this[name].bind(this);
      if (!name.endsWith('Sync') || name === 'existsSync') continue;
      this[name.slice(0, -4)] = (...args) => {
        const callback = typeof args.at(-1) === 'function' && args.pop();
        let result;
        try {
          result = this[name](...args);
        } catch (err) {
          if (!callback) throw err;
          return callback(err);
        }
        if (callback) callback(null, result);
      };
    }
    this.realpathSync.native = this.realpathSync;
    this.realpath.native = this.realpath;
  }

  #has(name) {
    return this.directories.has(name) || Object.hasOwn(this.files, name) || Object.hasOwn(this.symlinks, name);
  }

  #resolve(file, syscall, { followFinal = true, allowMissing = false } = {}) {
    if (!file) throw error('ENOENT', syscall, file);
    const absolute = path.isAbsolute(file) ? file : this.cwd + '/' + file;
    let remaining = absolute.split('/').filter(Boolean);
    if (absolute.endsWith('/')) remaining.push('.');
    const parts = [];
    let links = 0;
    while (remaining.length) {
      const part = remaining.shift();
      if (part === '..') {
        parts.pop();
        continue;
      }
      if (part === '.') continue;
      const name = '/' + [...parts, part].join('/');
      if ((followFinal || remaining.length) && Object.hasOwn(this.symlinks, name)) {
        if (++links > 40) throw error('ELOOP', syscall, absolute);
        const target = this.symlinks[name];
        if (path.isAbsolute(target)) parts.length = 0;
        const targetParts = target.split('/').filter(Boolean);
        if (target.endsWith('/')) targetParts.push('.');
        remaining = [...targetParts, ...remaining];
        continue;
      }
      if (remaining.length && Object.hasOwn(this.files, name)) throw error('ENOTDIR', syscall, absolute);
      if (!allowMissing && !this.#has(name)) throw error('ENOENT', syscall, absolute);
      parts.push(part);
    }
    return '/' + parts.join('/');
  }

  mkdirSync(file, options) {
    const dir = this.#resolve(file, 'mkdir', { followFinal: false, allowMissing: true });
    if (this.#has(dir)) {
      if (options?.recursive && this.statSync(dir).isDirectory()) return;
      throw error('EEXIST', 'mkdir', dir);
    }
    const parent = path.dirname(dir);
    let first;
    if (!this.directories.has(parent)) {
      if (Object.hasOwn(this.files, parent)) throw error('ENOTDIR', 'mkdir', parent);
      if (!options?.recursive) throw error('ENOENT', 'mkdir', dir);
      first = this.mkdirSync(parent, options);
    }
    this.revision++;
    this.directories.add(dir);
    this.#fileMetadata(dir);
    if (options?.recursive) return first ?? dir;
  }

  writeFileSync(file, content, options) {
    const name = this.#resolve(file, 'open', { allowMissing: true });
    if (this.directories.has(name)) throw error('EISDIR', 'open', name);
    // Existing virtual modules can be registered before their parent directories.
    const parent = path.dirname(name);
    if (!this.directories.has(parent)) this.mkdirSync(parent, { recursive: true });
    if (!Object.hasOwn(this.files, name) && options?.mode != null) {
      this.modes[name] = Number(options.mode) & 0o7777;
    }
    this.revision++;
    this.files[name] = content;
    this.#fileMetadata(name).mtimeMs = Date.now();
  }

  appendFileSync(file, content, options) {
    const name = this.#resolve(file, 'open', { allowMissing: true });
    if (!this.existsSync(name)) return this.writeFileSync(name, content, options);
    const existing = this.readFileSync(name);
    if (typeof existing === 'string' && typeof content === 'string') {
      return this.writeFileSync(name, existing + content);
    }

    const bytes = value => typeof value === 'string'
      ? encode(value)
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const before = bytes(existing);
    const after = bytes(content);
    const combined = new Uint8Array(before.length + after.length);
    combined.set(before);
    combined.set(after, before.length);
    this.writeFileSync(name, combined);
  }

  readFileSync(file, options) {
    const name = this.#resolve(file, 'open');
    if (this.directories.has(name)) throw error('EISDIR', 'open', name);
    if (!Object.hasOwn(this.files, name)) throw error('ENOENT', 'open', name);
    // Immutable package bundles cross worker boundaries as Blob handles.
    const fileData = this.files[name];
    const content = typeof FileReaderSync !== 'undefined' && fileData instanceof Blob ? new FileReaderSync().readAsText(fileData) : fileData;
    const encoding = typeof options === 'string' ? options : options?.encoding;
    if (encoding && ArrayBuffer.isView(content)) {
      const decoder = encoding === 'utf8' || encoding === 'utf-8'
        ? (utf8 ??= new TextDecoder())
        : new TextDecoder(encoding);
      return decoder.decode(content);
    }
    return content;
  }

  existsSync(file) {
    try {
      this.#resolve(file, 'access');
      return true;
    } catch {
      return false;
    }
  }

  accessSync(file, mode = constants.F_OK) {
    const name = this.#resolve(file, 'access');
    const permissions = this.#mode(name);
    if ((mode & constants.R_OK && !(permissions & 0o444)) ||
        (mode & constants.W_OK && !(permissions & 0o222)) ||
        (mode & constants.X_OK && !(permissions & 0o111))) {
      throw error('EACCES', 'access', name);
    }
  }

  realpathSync(file) {
    return this.#resolve(file, 'realpath');
  }

  symlinkSync(target, file) {
    if (!target) throw error('ENOENT', 'symlink', file);
    const name = this.#resolve(file, 'symlink', { followFinal: false, allowMissing: true });
    if (this.#has(name)) throw error('EEXIST', 'symlink', name);
    if (!this.directories.has(path.dirname(name))) throw error('ENOENT', 'symlink', name);
    this.revision++;
    this.symlinks[name] = target;
    this.#fileMetadata(name);
  }

  readlinkSync(file, options) {
    const name = this.#resolve(file, 'readlink', { followFinal: false });
    if (!Object.hasOwn(this.symlinks, name)) throw error('EINVAL', 'readlink', name);
    const target = this.symlinks[name];
    return (typeof options === 'string' ? options : options?.encoding) === 'buffer'
      ? encode(target) : target;
  }

  #mode(name) {
    return this.modes[name] ?? (this.directories.has(name) ? 0o755 : 0o644);
  }

  chmodSync(file, mode) {
    const name = this.#resolve(file, 'chmod');
    this.modes[name] = Number(mode) & 0o7777;
  }

  #fileMetadata(name) {
    if (!this.#metadata.has(name)) {
      this.#metadata.set(name, { ino: this.#nextIno++, mtimeMs: Date.now() });
    }
    return this.#metadata.get(name);
  }

  utimesSync(file, atime, mtime) {
    const name = this.#resolve(file, 'utime');
    this.#fileMetadata(name).mtimeMs = mtime instanceof Date ? mtime.getTime() : Number(mtime) * 1000;
  }

  openSync(file, flags, mode) {
    if (flags !== 'r' && flags !== 'w') throw error('EINVAL', 'open', file);
    if (flags === 'w') this.writeFileSync(file, '', { mode });
    const name = this.#resolve(file, 'open');
    const fd = this.#nextDescriptor++;
    this.#descriptors.set(fd, { name, flags, position: 0 });
    return fd;
  }

  #descriptor(fd, syscall, flags) {
    const descriptor = this.#descriptors.get(fd);
    if (!descriptor || (flags && flags !== descriptor.flags)) throw error('EBADF', syscall, fd);
    return descriptor;
  }

  readSync(fd, buffer, offset, length, position) {
    const descriptor = this.#descriptor(fd, 'read', 'r');
    const data = this.readFileSync(descriptor.name);
    const bytes = typeof data === 'string' ? encode(data) : data;
    const start = position ?? descriptor.position;
    const chunk = bytes.subarray(start, start + length);
    buffer.set(chunk, offset);
    if (position == null) descriptor.position += chunk.length;
    return chunk.length;
  }

  writeSync(fd, data, offset, length, position) {
    const descriptor = this.#descriptor(fd, 'write', 'w');
    const string = typeof data === 'string';
    const bytes = string ? encode(data) : data.subarray(offset, offset + length);
    const explicitPosition = string ? offset : position;
    const start = explicitPosition ?? descriptor.position;
    const existing = this.readFileSync(descriptor.name);
    const previous = typeof existing === 'string' ? encode(existing) : existing;
    const next = new Uint8Array(Math.max(previous.length, start + bytes.length));
    next.set(previous);
    next.set(bytes, start);
    this.writeFileSync(descriptor.name, next);
    if (explicitPosition == null) descriptor.position += bytes.length;
    return bytes.length;
  }

  closeSync(fd) {
    this.#descriptor(fd, 'close');
    this.#descriptors.delete(fd);
  }

  fsyncSync(fd) {
    this.#descriptor(fd, 'fsync');
  }

  cpSync(from, to, { recursive = false, force = true, errorOnExist = false, dereference = false, verbatimSymlinks = false } = {}) {
    const source = this.#resolve(from, 'cp', { followFinal: dereference });
    const target = this.#resolve(to, 'cp', { followFinal: false, allowMissing: true });
    const stat = this.lstatSync(source);
    const directory = stat.isDirectory();
    if (source === target || (directory && target.startsWith(source === '/' ? '/' : source + '/'))) {
      throw error('EINVAL', 'cp', target);
    }

    if (directory) {
      if (!recursive) throw error('EISDIR', 'cp', source);
      this.mkdirSync(target, { recursive: true });
      for (const name of this.readdirSync(source)) {
        this.cpSync(path.join(source, name), path.join(target, name), {
          recursive, force, errorOnExist, dereference, verbatimSymlinks,
        });
      }
    } else {
      if (this.#has(target) && !force) {
        if (errorOnExist) throw error('EEXIST', 'cp', target);
        return;
      }
      if (stat.isSymbolicLink()) {
        const link = this.readlinkSync(source);
        if (this.#has(target)) this.unlinkSync(target);
        this.mkdirSync(path.dirname(target), { recursive: true });
        this.symlinkSync(verbatimSymlinks ? link : path.resolve(path.dirname(source), link), target);
      } else {
        if (Object.hasOwn(this.symlinks, target)) this.unlinkSync(target);
        const contents = this.readFileSync(source);
        this.writeFileSync(target, typeof contents === 'string' ? contents : contents.slice());
        this.chmodSync(target, stat.mode);
      }
    }
  }

  #stat(file, syscall, followFinal, options) {
    let name;
    try {
      name = this.#resolve(file, syscall, { followFinal });
    } catch (err) {
      if (err.code === 'ENOENT' && options?.throwIfNoEntry === false) return;
      throw err;
    }
    const directory = this.directories.has(name);
    const link = Object.hasOwn(this.symlinks, name);
    const content = link ? this.symlinks[name] : this.files[name];
    const permissions = link ? 0o777 : this.#mode(name);
    return {
      ...this.#fileMetadata(name),
      size: typeof content === 'string' ? encode(content).length : content?.byteLength ?? content?.size ?? 0,
      mode: (directory ? 0o040000 : link ? 0o120000 : 0o100000) | permissions,
      isFile: () => !directory && !link,
      isDirectory: () => directory,
      isSymbolicLink: () => link,
    };
  }

  statSync(file, options) {
    return this.#stat(file, 'stat', true, options);
  }

  lstatSync(file, options) {
    return this.#stat(file, 'lstat', false, options);
  }

  renameSync(from, to) {
    const source = this.#resolve(from, 'rename', { followFinal: false });
    const target = this.#resolve(to, 'rename', { followFinal: false, allowMissing: true });
    const directory = this.directories.has(source);
    if (source === target) return;
    if (source === '/' || target.startsWith(source + '/')) throw error('EINVAL', 'rename', source);
    if (!this.statSync(path.dirname(target)).isDirectory()) throw error('ENOTDIR', 'rename', target);
    if (this.#has(target)) {
      if (directory !== this.directories.has(target)) {
        throw error(directory ? 'ENOTDIR' : 'EISDIR', 'rename', target);
      }
      if (directory && this.readdirSync(target).length) throw error('ENOTEMPTY', 'rename', target);
      if (directory) {
        delete this.modes[target];
        this.#metadata.delete(target);
      } else {
        this.unlinkSync(target);
      }
    }

    this.revision++;
    const within = name => name === source || name.startsWith(source + '/');
    for (const dir of [...this.directories].filter(within)) {
      this.directories.delete(dir);
      this.directories.add(target + dir.slice(source.length));
    }
    for (const entries of [this.files, this.symlinks, this.modes]) {
      for (const name of Object.keys(entries).filter(within)) {
        entries[target + name.slice(source.length)] = entries[name];
        delete entries[name];
      }
    }
    for (const name of [...this.#metadata.keys()].filter(within)) {
      this.#metadata.set(target + name.slice(source.length), this.#metadata.get(name));
      this.#metadata.delete(name);
    }
  }

  rmSync(file, options) {
    const name = this.#resolve(file, 'rm', { followFinal: false, allowMissing: Boolean(options?.force) });
    if (!this.#has(name) && options?.force) return;
    if (!this.directories.has(name)) return this.unlinkSync(name);
    if (!options?.recursive || name === '/') throw error('EISDIR', 'rm', name);
    for (const child of this.readdirSync(name)) this.rmSync(path.join(name, child), options);
    this.rmdirSync(name);
  }

  rmdirSync(file) {
    const name = this.#resolve(file, 'rmdir', { followFinal: false });
    if (!this.directories.has(name)) throw error('ENOTDIR', 'rmdir', name);
    if (name === '/') throw error('EBUSY', 'rmdir', name);
    if (this.readdirSync(name).length) throw error('ENOTEMPTY', 'rmdir', name);
    this.revision++;
    this.directories.delete(name);
    delete this.modes[name];
    this.#metadata.delete(name);
  }

  unlinkSync(file) {
    const name = this.#resolve(file, 'unlink', { followFinal: false });
    if (this.directories.has(name)) throw error('EISDIR', 'unlink', name);
    this.revision++;
    delete this.files[name];
    delete this.symlinks[name];
    delete this.modes[name];
    this.#metadata.delete(name);
  }

  readdirSync(file, options) {
    const dir = this.#resolve(file, 'scandir');
    if (!this.directories.has(dir)) throw error('ENOTDIR', 'scandir', dir);
    return [...this.directories, ...Object.keys(this.files), ...Object.keys(this.symlinks)]
      .filter(name => name !== dir && path.dirname(name) === dir)
      .sort()
      .map(name => options?.withFileTypes
        ? { name: path.basename(name), parentPath: dir, ...this.lstatSync(name) }
        : path.basename(name));
  }
}

globalThis.fs ??= new InMemoryFS();
const fs = globalThis.fs;
export default fs;
export { fs as 'module.exports' };
