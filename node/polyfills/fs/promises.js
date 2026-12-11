import fs from './index.js';

const promises = Object.fromEntries(
  ['access', 'appendFile', 'cp', 'lstat', 'mkdir', 'readFile', 'readdir', 'realpath', 'rename', 'rm', 'stat', 'unlink', 'writeFile']
    .map(name => [name, async (...args) => fs[name + 'Sync'](...args)])
);

export default promises;
export { promises as 'module.exports' };
