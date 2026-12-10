import { Visitor } from 'rolldown/utils'

const names = new Set(['require', 'module', '__dirname', '__filename'])

// Only unbound CommonJS names belong to the loader. Resolve references on
// scope exit so declarations later in the same scope also shadow them.
export function commonJSReferences(ast) {
  let scope
  const ignored = new Set()
  function enter() {
    scope = { parent: scope, bindings: new Set(), refs: [] }
  }
  function leave() {
    const { parent, bindings, refs } = scope
    for (const ref of refs) if (!bindings.has(ref.name)) parent.refs.push(ref)
    scope = parent
  }
  function bind(node, owner = scope) {
    if (!node) return
    switch (node.type) {
      case 'Identifier': owner.bindings.add(node.name); break
      case 'RestElement': bind(node.argument, owner); break
      case 'AssignmentPattern': bind(node.left, owner); break
      case 'ArrayPattern': for (const item of node.elements) bind(item, owner); break
      case 'ObjectPattern': for (const prop of node.properties) bind(prop.value ?? prop.argument, owner); break
    }
  }
  function enterFunction(node) {
    if (node.type === 'FunctionDeclaration') bind(node.id)
    enter()
    scope.function = true
    bind(node.id)
    for (const param of node.params) bind(param)
  }
  function ignoreKey(node) {
    if (!node.computed) ignored.add(node.key)
  }
  const visitors = {
    Identifier(node) {
      if (names.has(node.name) && !ignored.has(node)) scope.refs.push(node)
    },
    VariableDeclaration(node) {
      let owner = scope
      if (node.kind === 'var') while (owner.parent && !owner.function) owner = owner.parent
      for (const decl of node.declarations) bind(decl.id, owner)
    },
    ImportDeclaration(node) {
      for (const spec of node.specifiers) {
        bind(spec.local)
        ignored.add(spec.imported)
      }
    },
    MemberExpression(node) { if (!node.computed) ignored.add(node.property) },
    Property: ignoreKey,
    MethodDefinition: ignoreKey,
    PropertyDefinition: ignoreKey,
    ClassDeclaration(node) { bind(node.id) },
    ClassExpression(node) { enter(); bind(node.id) },
    'ClassExpression:exit': leave,
    CatchClause(node) { enter(); bind(node.param) },
    'CatchClause:exit': leave,
  }
  for (const type of ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']) {
    visitors[type] = enterFunction
    visitors[type + ':exit'] = leave
  }
  for (const type of ['BlockStatement', 'ForStatement', 'ForOfStatement', 'ForInStatement', 'SwitchStatement', 'StaticBlock']) {
    visitors[type] = enter
    visitors[type + ':exit'] = leave
  }
  enter()
  new Visitor(visitors).visit(ast)
  return new Set(scope.refs.filter(ref => !scope.bindings.has(ref.name)))
}
