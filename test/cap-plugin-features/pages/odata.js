import { serve } from '../lib/bookshop/serve';
import { Display } from '../lib/utils';

Display.set('served', 'Starting...')
await serve()
console.debug('app started');
Display.set('served', 'Application started')

const url = '/browse/Books'
Display.set('odata', `OData Response for ${url}:\n\nloading...`)
const response = await app.handle({ url })
console.debug('response', response);

Display.set('odata', `OData Response for ${url}:\n\n${JSON.stringify(JSON.parse(response.body), null, 2)}`)
