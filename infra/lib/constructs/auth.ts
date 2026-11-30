import * as cdk from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaNodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { Construct } from 'constructs';
import { BRAND } from '@launchqa/core';
import * as path from 'path';

export interface AuthConstructProps {
  env: 'dev' | 'prod';
  table: dynamodb.ITable;
}

export class AuthConstruct extends Construct {
  public readonly userPool: cognito.UserPool;
  public readonly userPoolDomain: cognito.UserPoolDomain;
  public readonly widgetClient: cognito.UserPoolClient;
  public readonly dashboardClient: cognito.UserPoolClient;
  public readonly preTokenLambda: lambdaNodejs.NodejsFunction;

  constructor(scope: Construct, id: string, props: AuthConstructProps) {
    super(scope, id);
    const { env, table } = props;
    const isProd = env === 'prod';

    // ── Pre-Token Generation Lambda (V2 — Essentials tier) ───────────────────
    this.preTokenLambda = new lambdaNodejs.NodejsFunction(this, 'PreTokenLambda', {
      entry: path.join(
        __dirname,
        '../../../packages/api/src/triggers/pre-token-generation.ts',
      ),
      runtime: lambda.Runtime.NODEJS_20_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'handler',
      environment: {
        DYNAMODB_TABLE_NAME: table.tableName,
      },
      bundling: {
        externalModules: ['@aws-sdk/*'],
      },
      logRetention: isProd
        ? logs.RetentionDays.ONE_MONTH
        : logs.RetentionDays.ONE_WEEK,
    });

    // Grant read access to the DynamoDB table for user lookups
    table.grantReadData(this.preTokenLambda);

    // ── Cognito User Pool ─────────────────────────────────────────────────────
    this.userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: `${BRAND.slug}-${env}`,
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: {
        sms: false,
        otp: true,
      },
      passwordPolicy: {
        minLength: 8,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: false,
      },
      customAttributes: {
        orgId: new cognito.StringAttribute({ mutable: true }),
        role: new cognito.StringAttribute({ mutable: true }),
      },
      deletionProtection: isProd,
      removalPolicy: isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
    });

    // ── Pre-Token Generation V2 trigger (via addTrigger for Essentials/V2 support) ──
    // PRE_TOKEN_GENERATION_CONFIG + V2_0 enables access token claims injection.
    this.userPool.addTrigger(
      cognito.UserPoolOperation.PRE_TOKEN_GENERATION_CONFIG,
      this.preTokenLambda,
      cognito.LambdaVersion.V2_0,
    );

    // ── Essentials tier (L1 escape hatch) ────────────────────────────────────
    const cfnPool = this.userPool.node.defaultChild as cognito.CfnUserPool;
    cfnPool.userPoolTier = 'ESSENTIALS';

    // ── Email OTP + Passkeys (L1 escape hatch) ────────────────────────────────
    cfnPool.addPropertyOverride('SignInPolicy', {
      AllowedFirstAuthFactors: ['PASSWORD', 'EMAIL_OTP', 'WEB_AUTHN'],
    });

    // ── User Groups ──────────────────────────────────────────────────────────
    for (const groupName of ['owner', 'developer', 'tester']) {
      new cognito.CfnUserPoolGroup(this, `Group-${groupName}`, {
        userPoolId: this.userPool.userPoolId,
        groupName,
        description: `${groupName} group for ${BRAND.name}`,
      });
    }

    // ── Cognito Managed Login domain ─────────────────────────────────────────
    this.userPoolDomain = this.userPool.addDomain('Domain', {
      cognitoDomain: {
        domainPrefix: `${BRAND.slug}-${env}`,
      },
    });

    // ── CloudWatch Log Group for Cognito ─────────────────────────────────────
    new logs.LogGroup(this, 'UserPoolLogGroup', {
      logGroupName: `/aws/cognito/userpools/${BRAND.slug}-${env}`,
      retention: isProd ? logs.RetentionDays.ONE_MONTH : logs.RetentionDays.ONE_WEEK,
      removalPolicy: isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
    });

    // ── App Client: agency-dashboard (confidential) ───────────────────────────
    this.dashboardClient = this.userPool.addClient('DashboardClient', {
      userPoolClientName: 'agency-dashboard',
      generateSecret: true,
      authFlows: {
        // Authorization Code + PKCE only — no implicit or password flows
        userPassword: false,
        userSrp: false,
        custom: false,
      },
      oAuth: {
        flows: {
          authorizationCodeGrant: true,
          implicitCodeGrant: false,
        },
        scopes: [
          cognito.OAuthScope.OPENID,
          cognito.OAuthScope.EMAIL,
          cognito.OAuthScope.PROFILE,
        ],
        callbackUrls: [
          'http://localhost:3001/callback',
          // Production URL added after domain is provisioned
        ],
      },
      accessTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(30),
      preventUserExistenceErrors: true,
      enableTokenRevocation: true,
    });

    // ── App Client: storefront-widget (public) ────────────────────────────────
    this.widgetClient = this.userPool.addClient('WidgetClient', {
      userPoolClientName: 'storefront-widget',
      generateSecret: false,
      authFlows: {
        userPassword: false,
        userSrp: false,
        custom: false,
      },
      oAuth: {
        flows: {
          authorizationCodeGrant: true,
          implicitCodeGrant: false,
        },
        scopes: [
          cognito.OAuthScope.OPENID,
          cognito.OAuthScope.EMAIL,
          cognito.OAuthScope.PROFILE,
        ],
        callbackUrls: [
          'http://localhost:3000/callback',
          // Per-store callback URLs updated at install time
        ],
      },
      // Essentials tier supports sub-hour token validity
      accessTokenValidity: cdk.Duration.minutes(15),
      refreshTokenValidity: cdk.Duration.days(7),
      preventUserExistenceErrors: true,
      enableTokenRevocation: true,
    });
  }
}
