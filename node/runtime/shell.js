import { resolveExecutable } from './executable.js'
import { homeDirectory, projectRoot } from './project-paths.js'
import fs from '../polyfills/fs/index.js'
import path from '../polyfills/path.js'

const operators = new Set(['&&', '>', '>>'])

function tokenize(command, env) {
  const tokens = []
  let word = ''
  let parts = []
  let inWord = false
  let quote

  function flush() {
    if (inWord) tokens.push({ word: parts.length ? [...parts, word] : word })
    parts = []
    word = ''
    inWord = false
  }

  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    if (char === '\\' && quote !== "'") {
      if (++i === command.length) throw Error('Expected a character after backslash')
      if (quote === '"' && !'"\\$`\n'.includes(command[i])) word += '\\'
      word += command[i]
      inWord = true
    } else if (char === '$' && quote !== "'" && /^\w/.test(command[i + 1] ?? '')) {
      const [name] = command.slice(i + 1).match(/^\w+/)
      parts.push(word, { name })
      word = ''
      i += name.length
      inWord = true
    } else if (quote) {
      if (char === quote) quote = undefined
      else word += char
    } else if (char === "'" || char === '"') {
      quote = char
      inWord = true
    } else if (char === '~' && !inWord && /^(?:$|[\/\s>&])/.test(command.slice(i + 1))) {
      word = env.HOME || homeDirectory
      inWord = true
    } else if (/\s/.test(char)) {
      flush()
    } else {
      const pair = command.slice(i, i + 2)
      const operator = operators.has(pair) ? pair : char
      if (operators.has(operator)) {
        flush()
        tokens.push({ operator })
        i += operator.length - 1
      } else {
        word += char
        inWord = true
      }
    }
  }
  if (quote) throw Error('Unclosed quote')
  flush()
  return tokens
}

function* shellCommands(command, env) {
  if (Array.isArray(command)) {
    yield { argv: command, redirects: [] }
    return
  }
  const tokens = tokenize(command, env)
  const commands = []
  let argv = []
  let redirects = []

  function finish() {
    if (!argv.length) throw Error('Expected a command')
    commands.push({ argv, redirects })
    argv = []
    redirects = []
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.operator === '&&') {
      finish()
    } else if (token.operator) {
      const target = tokens[++i]?.word
      if (!target) throw Error(`Expected a file after ${token.operator}`)
      redirects.push({ target, append: token.operator === '>>' })
    } else {
      argv.push(token.word)
    }
  }
  if (tokens.length) finish()
  // Parse the entire chain before running it, but expand each command
  // after the preceding cd has updated PWD. Quoted literals stay intact.
  function expand(word) {
    if (typeof word === 'string') return word
    return word.map(part => typeof part === 'string' ? part : env[part.name] ?? '').join('')
  }
  for (const { argv, redirects } of commands) {
    yield {
      argv: argv.map(expand),
      redirects: redirects.map(({ target, append }) => ({ target: expand(target), append })),
    }
  }
}

export function parse(command, env) {
  return [...shellCommands(command, env)]
}

function operands(command, args, allowed) {
  const files = []
  const flags = new Set()
  let options = true
  for (const arg of args) {
    if (options && arg === '--') {
      options = false
    } else if (options && /^-.+/.test(arg)) {
      for (const flag of arg.slice(1)) {
        if (!allowed.includes(flag)) throw Error(`${command}: unsupported option -${flag}`)
        flags.add(flag)
      }
    } else {
      files.push(arg)
    }
  }
  return { files, flags }
}

export function createShell(execute, initialCwd = projectRoot, env = {}) {
  let cwd = path.resolve(projectRoot, initialCwd)
  const absolute = file => path.resolve(cwd, file)
  const builtins = {
    pwd: () => cwd + '\n',
    command([flag, name]) {
      if (flag !== '-v' || !name) throw Error('Usage: command -v <name>')
      const file = Object.hasOwn(builtins, name) ? name : resolveExecutable(name, cwd, env)
      if (!file) throw Error(name + ': command not found')
      return file + '\n'
    },
    ls(args) {
      const { files, flags } = operands('ls', args, 'a')
      if (!files.length) files.push('.')
      return files.map(file => {
        const target = absolute(file)
        if (!fs.statSync(target).isDirectory()) return file + '\n'
        const names = fs.readdirSync(target)
        const entries = flags.has('a') ? ['.', '..', ...names] : names.filter(name => !name.startsWith('.'))
        const heading = files.length > 1 ? file + ':\n' : ''
        return heading + (entries.length ? entries.join('\n') + '\n' : '')
      }).join(files.length > 1 ? '\n' : '')
    },
    cd(args) {
      if (args.length > 1) throw Error('cd: too many arguments')
      const target = absolute(args.length ? args[0] : env.HOME || homeDirectory)
      if (!fs.statSync(target).isDirectory()) throw Error(`cd: not a directory: ${target}`)
      env.PWD = cwd = target
    },
    mkdir(args) {
      const { files, flags } = operands('mkdir', args, 'p')
      if (!files.length) throw Error('mkdir: missing operand')
      for (const file of files) fs.mkdirSync(absolute(file), { recursive: flags.has('p') })
    },
    cat(args) {
      const { files } = operands('cat', args, '')
      if (!files.length) throw Error('cat: missing operand')
      return files.map(file => fs.readFileSync(absolute(file), 'utf8')).join('')
    },
    rm(args) {
      const { files, flags } = operands('rm', args, 'frR')
      const force = flags.has('f')
      if (!files.length && !force) throw Error('rm: missing operand')
      const recursive = flags.has('r') || flags.has('R')
      for (const file of files) fs.rmSync(absolute(file), { recursive, force })
    },
    echo(args) {
      const newline = args[0] !== '-n'
      return (newline ? args : args.slice(1)).join(' ') + (newline ? '\n' : '')
    },
  }

  return {
    has: name => Object.hasOwn(builtins, name),
    get cwd() { return cwd },
    async run(command, stdout) {
      const output = []
      const result = { text: '', failed: false }
      try {
        env.PWD = cwd
        for (const { argv, redirects } of shellCommands(command, env)) {
          // A later builtin or failed launch has its own exit status.
          delete result.exitCode
          let outputFile
          for (const { target, append } of redirects) {
            if (!target) throw Error('Expected a file after ' + (append ? '>>' : '>'))
            outputFile = absolute(target)
            const parent = path.dirname(outputFile)
            if (!fs.statSync(parent).isDirectory()) throw Error(`Not a directory: ${parent}`)
            if (!append || !fs.existsSync(outputFile)) fs.writeFileSync(outputFile, '')
            else if (fs.statSync(outputFile).isDirectory()) throw Error(`Is a directory: ${outputFile}`)
          }

          const [name, ...args] = argv
          const { text = '', failed = false, ...details } = Object.hasOwn(builtins, name)
            ? { text: builtins[name](args) }
            : await execute(argv, cwd, outputFile)
          Object.assign(result, details)
          if (outputFile && !failed) {
            fs.appendFileSync(outputFile, text)
          } else if (stdout && text && !failed) {
            stdout.write(text)
          } else if (text) {
            output.push(text)
          }
          if (failed) {
            result.failed = true
            break
          }
        }
      } catch (error) {
        result.failed = true
        output.push(error.message)
      }
      result.text = output.join('')
      return result
    },
  }
}
