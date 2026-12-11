const availableParallelism = () => globalThis.navigator?.hardwareConcurrency || 1;

const os = {
  homedir: () => '/home',
  tmpdir: () => '/tmp',
  platform: () => globalThis.process?.platform || 'browser',
  EOL: '\n',
  availableParallelism,
  type: () => 'Linux',
  release: () => '0',
  constants: { errno: {} },
  cpus: () => Array.from({ length: availableParallelism() }, () => ({
    model: 'Browser', speed: 0, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 },
  })),
};

export default os;
export { os as 'module.exports' };
