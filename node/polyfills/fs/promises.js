import fs from './index.js';

const promises = Object.fromEntries(
  ['access', 'appendFile', 'chmod', 'cp', 'lstat', 'mkdir', 'readFile', 'readdir', 'readlink', 'realpath',
    'rename', 'rm', 'rmdir', 'stat', 'symlink', 'unlink', 'utimes', 'writeFile']
    .map(name => [name, async (...args) => fs[name + 'Sync'](...args)])
);

promises.open = async (...args) => {
  const fd = fs.openSync(...args);
  return {
    fd,
    async read(buffer, offset, length, position) {
      return { buffer, bytesRead: fs.readSync(fd, buffer, offset, length, position) };
    },
    async close() {
      fs.closeSync(fd);
    },
  };
};

export default promises;
export { promises as 'module.exports' };
