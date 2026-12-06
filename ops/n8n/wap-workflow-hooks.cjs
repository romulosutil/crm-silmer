'use strict';

const { createRequire } = require('node:module');
const { BadRequestError } = createRequire(
  '/usr/local/lib/node_modules/n8n/package.json',
)('@n8n/errors');
const { guardWorkflowMutation } = require('./wap-ingress-runtime.cjs');

module.exports = {
  workflow: {
    create: [
      async function guardPersonalWorkflowCreation(workflow) {
        try {
          guardWorkflowMutation(null, workflow);
        } catch {
          throw new BadRequestError('WAP_WORKFLOW_WRITE_DENIED');
        }
      },
    ],
  },
};
