import chart from './examples/chart.js?raw'
import counter from './examples/index.jsx?raw'

const catalog = 'bookshop/srv/cat-service.cds'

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
    commands: (files, hasCds) => [
      ...hasCds ? [] : ['npm install -g @sap/cds-dk@10.2.1'],
      Object.hasOwn(files, catalog)
        ? 'cd bookshop && cds serve'
        : 'mkdir -p bookshop && cd bookshop && cds init --add nodejs,sample && cds serve',
    ],
  },
]
