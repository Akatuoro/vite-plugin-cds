
export class Display {
    static set(name, content, parent) {
        let el = document.getElementById(name)
        if (!el) {
            const p = document.getElementById(parent ?? 'app')
            el = document.createElement('pre')
            p.appendChild(el)
            el.id = name
        }
        el.textContent = content
    }

    static async repl(fn) {
        Display.repl.id ??= 0
        const id = Display.repl.id++
        const fnBody = fn.toString()
        const cmd = '> ' + fnBody.slice(fnBody.indexOf('=>') + 3)

        const set = txt => Display.set(`repl-${id}`, txt, 'repl')
        set(`${cmd}\nloading...`)

        try {
            const result = fnBody.startsWith('async')? await fn() : fn()
            set(`${cmd}\n${typeof result === 'string'? result : JSON.stringify(result)}`)
        }
        catch (e) {
            console.log('Error: ', e)
            set(`${cmd}\nError: ${e instanceof Error? e.message : JSON.stringify(e)}`)
        }
    }

    static add(content) {
        const appDiv = document.getElementById('app')
        const toAdd = document.createElement('pre');
        toAdd.textContent = content
        appDiv.appendChild(toAdd);
    }
}

export function traceConsole(cbs) {
    const old = {
        debug: console.debug,
        log: console.log,
        info: console.info,
        warn: console.warn,
        error: console.error,
    }

    console.debug = (...args) => {
        cbs.debug?.(...args)
        old.debug(...args)
    }

    console.log = (...args) => {
        cbs.log?.(...args)
        old.log(...args)
    }

    console.info = (...args) => {
        cbs.info?.(...args)
        old.info(...args)
    }

    console.warn = (...args) => {
        cbs.warn?.(...args)
        old.warn(...args)
    }

    console.error = (...args) => {
        cbs.error?.(...args)
        old.error(...args)
    }

    return () => {
        Object.assign(console, old)
    }
}
