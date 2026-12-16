// Tarjan's algorithm returns components in dependency-first order. External
// imports already have a URL in the process and aren't vertices of this graph.
export function components(edges) {
  const visited = new Map()
  const stack = []
  const result = []
  function visit(id) {
    const index = visited.size
    const node = { index, low: index, active: true }
    visited.set(id, node)
    stack.push(id)
    for (const dep of edges.get(id)) {
      if (!edges.has(dep)) continue
      const other = visited.get(dep)
      if (!other) {
        visit(dep)
        node.low = Math.min(node.low, visited.get(dep).low)
      } else if (other.active) {
        node.low = Math.min(node.low, other.index)
      }
    }
    if (node.low !== index) return
    const group = []
    let member
    do {
      member = stack.pop()
      visited.get(member).active = false
      group.push(member)
    } while (member !== id)
    result.push(group)
  }
  for (const id of edges.keys()) if (!visited.has(id)) visit(id)
  return result
}

function cyclic(edges, group) {
  return group.length > 1 || edges.get(group[0]).includes(group[0])
}

export async function generateChunks(build, edges, inline = false) {
  const groups = new Map()
  for (const group of components(edges)) {
    if (!cyclic(edges, group)) continue
    const name = 'cycle-' + groups.size
    for (const id of group) groups.set(id, name)
  }
  // Generated helpers and shared chunks can introduce new edges. Verify what
  // Rolldown emitted before linking. For data: URLs, group the graph up front
  // so shared dependencies aren't recursively embedded in every importer.
  for (const fallback of inline ? [true] : [false, true]) {
    const options = { format: 'es', entryFileNames: '[name]-[hash].js' }
    if (groups.size || fallback) {
      options.strictExecutionOrder = true
      options.codeSplitting = { groups: [{
        debugName: 'static cycles',
        includeDependenciesRecursively: false,
        name: id => fallback ? (edges.has(id) ? 'graph' : null) : groups.get(id) ?? null,
      }] }
    }
    const { output } = await build.generate(options)
    const chunks = new Map(output.map(chunk => [chunk.fileName, chunk]))
    const imports = new Map(output.map(chunk => [chunk.fileName, chunk.imports]))
    const order = components(imports)
    const cycle = order.find(group => cyclic(imports, group))
    if (!cycle) return order.map(([name]) => chunks.get(name))
    if (fallback) throw Error('Could not combine cyclic output chunks: ' + cycle.join(', '))
    // Retry once with all source modules together, retaining the public entries.
  }
}
