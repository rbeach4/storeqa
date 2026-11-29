import * as cdk from 'aws-cdk-lib';
import { BRAND } from '@launchqa/core';

const app = new cdk.App();
const env = app.node.tryGetContext('env') as string | undefined;

if (!env) {
  throw new Error('Pass --context env=dev or --context env=prod');
}

if (env !== 'dev' && env !== 'prod') {
  throw new Error(`Unknown env "${env}"; expected dev or prod`);
}

const tags: Record<string, string> = {
  project: BRAND.slug,
  env,
};

// Apply tags to all resources in this app
cdk.Tags.of(app).add('project', tags.project);
cdk.Tags.of(app).add('env', tags.env);

// Stacks are added in Step 2b.
// import { BaseStack } from '../lib/base-stack';
// new BaseStack(app, `${BRAND.slug}-base-${env}`, { env: { account, region }, brandEnv: env });

app.synth();
