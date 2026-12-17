const http = require('node:http')

http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html')
  res.end(`
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-content: center;
        justify-items: center;
        gap: 18px;
        background: #f6f4ee;
        color: #252425;
        font: 34px Georgia;
      }
    </style>
    <svg width="60" height="60" fill="#795ade" aria-hidden="true">
      <ellipse cx="30" cy="30" rx="7" ry="29"/>
      <ellipse cx="30" cy="30" rx="7" ry="29" transform="rotate(60 30 30)"/>
      <ellipse cx="30" cy="30" rx="7" ry="29" transform="rotate(120 30 30)"/>
    </svg>
    Hello, world!
  `)
}).listen(3000)
