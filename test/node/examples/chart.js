import { max, scaleLinear, select } from 'd3'

const visits = Object.entries({ Mon: 40, Tue: 68, Wed: 49, Thu: 83, Fri: 95 })
const width = scaleLinear([0, max(visits, d => d[1])], ['0%', '100%'])
const page = select(document.body)
page.append('h1').text('Weekly visits')
const detail = page.append('p').attr('aria-live', 'polite')
  .text('Select a bar to see its total.')

page.selectAll('button').data(visits).join('button')
  .style('display', 'block')
  .style('margin-bottom', '8px')
  .style('text-align', 'left')
  .style('width', ([day, count]) => width(count))
  .text(([day]) => day)
  .attr('aria-label', ([day, count]) => day + ', ' + count + ' visits')
  .on('pointerenter focus click', (_, [day, count]) => {
    detail.text(day + ' · ' + count + ' visits')
  })
