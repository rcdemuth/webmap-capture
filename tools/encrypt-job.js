'use strict';
// Local testing: node tools/encrypt-job.js '{"maps":["lrh408"],"lat":38.41,"lon":-82.36,"widthMi":20.95,"heightMi":11.5}'
// Prints the encrypted JOB value. Needs WEBMAP_KEY in the environment.
const { encrypt } = require('../src/crypto');
process.stdout.write(encrypt(process.env.WEBMAP_KEY, process.argv[2]));
