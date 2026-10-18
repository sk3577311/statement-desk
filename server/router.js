'use strict';
const express = require('express');
// express.Router whose handlers may be async: thrown errors and rejected promises go to the error handler.
module.exports = function router() {
  const r = express.Router();
  for (const m of ['get', 'post', 'put', 'patch', 'delete']) {
    const orig = r[m].bind(r);
    r[m] = (path, ...handlers) => orig(path, ...handlers.map(h => (req, res, next) => {
      try { const p = h(req, res, next); if (p && typeof p.catch === 'function') p.catch(next); } catch (e) { next(e); }
    }));
  }
  return r;
};
