import chart from './examples/chart.js?raw'
import counter from './examples/index.jsx?raw'

const catalog = 'bookshop/srv/cat-service.cds'

// Saved workspaces retain their lockfile but not installed dependencies.
function bookshopCommand(files) {
  if (!Object.hasOwn(files, catalog)) return 'mkdir -p bookshop && cd bookshop && cds init --add nodejs,sample && cds serve'
  if (Object.hasOwn(files, 'bookshop/package-lock.json') && !Object.keys(files).some(name => name.startsWith('bookshop/node_modules/'))) {
    return 'cd bookshop && npm install && cds serve'
  }
  return 'cd bookshop && cds serve'
}

export const examples = [
  {
    id: 'chart', label: 'D3 chart', file: 'chart.js', source: chart,
    description: 'Install D3 and explore weekly visits with the mouse or keyboard.',
    commands: () => ['npm install d3', 'rolldown chart.js'],
  },
  {
    id: 'react', label: 'React counter', file: 'index.jsx', source: counter,
    description: 'Install React and bundle an interactive JSX counter.',
    commands: () => ['npm install react react-dom', 'rolldown index.jsx'],
  },
  {
    id: 'cap', label: 'CAP bookshop', file: catalog,
    description: 'cds init --add nodejs,sample && cds serve',
    commands: (files, bins) => [
      ...bins.includes('cds') ? [] : ['npm install -g @sap/cds-dk@10.2.1'],
      bookshopCommand(files),
    ],
  },
]
