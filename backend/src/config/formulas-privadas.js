const path = require('node:path');

module.exports = path.resolve(process.env.PRIVATE_UPLOADS_DIR || path.resolve(__dirname, '../../private_uploads'));
