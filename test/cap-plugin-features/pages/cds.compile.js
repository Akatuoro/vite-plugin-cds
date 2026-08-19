process.env.DEBUG = 'all'
import cds from '@sap/cds';
import { Display } from '../lib/utils'

const model = 'entity MyEntity {key ID: Integer; name: String}';
const csn = cds.compile(model);

Display.set('compiled-model', `Compiled:\n\n${JSON.stringify(csn.definitions, null, 2)}`)
