'use strict';

importScripts('rules.js', 'ai.js');

self.onmessage = function (event) {
  var job = event.data;
  self.postMessage(self.RingsAI.choose(job.game, job.difficulty));
};
