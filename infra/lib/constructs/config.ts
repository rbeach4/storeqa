import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import { Construct } from 'constructs';
import { BRAND } from '@launchqa/core';

export interface ConfigConstructProps {
  env: 'dev' | 'prod';
}

export class ConfigConstruct extends Construct {
  constructor(scope: Construct, id: string, props: ConfigConstructProps) {
    super(scope, id);
    const { env } = props;
    const prefix = `/${BRAND.slug}/${env}`;

    // Shopify API key — String parameter (value must be set manually or via deploy step)
    new ssm.StringParameter(this, 'ShopifyApiKey', {
      parameterName: `${prefix}/shopify/api-key`,
      stringValue: 'REPLACE_ME',
      description: `Shopify API key for ${env}. Set this before deploying app services.`,
    });

    // Shopify API secret — SecureString (CDK cannot set SecureString values via L2;
    // use CfnParameter with Type: SecureString). Value must be updated manually or via
    // GitHub Actions deploy step after CDK creates the placeholder.
    new ssm.CfnParameter(this, 'ShopifyApiSecret', {
      name: `${prefix}/shopify/api-secret`,
      type: 'SecureString',
      value: 'REPLACE_ME',
      description: `Shopify API secret for ${env}. Set this before deploying app services.`,
    });

    // Cognito widget client ID — placeholder, updated after Cognito user pool is created.
    // In practice, CDK outputs the client ID via CfnOutput and a deploy script writes it here.
    new ssm.StringParameter(this, 'CognitoWidgetClientId', {
      parameterName: `${prefix}/cognito/widget-client-id`,
      stringValue: 'REPLACE_ME',
      description: `Cognito storefront-widget app client ID for ${env}.`,
    });

    // Monthly budget with alerts
    const alertEmail =
      (scope.node.tryGetContext('budget:alertEmail') as string | undefined) ??
      'rickybeach6@gmail.com';

    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: {
          amount: 50,
          unit: 'USD',
        },
        budgetName: `${BRAND.slug}-monthly-${env}`,
      },
      notificationsWithSubscribers: [
        {
          notification: {
            notificationType: 'ACTUAL',
            comparisonOperator: 'GREATER_THAN',
            threshold: 10,
            thresholdType: 'ABSOLUTE_VALUE',
          },
          subscribers: [
            {
              subscriptionType: 'EMAIL',
              address: alertEmail,
            },
          ],
        },
        {
          notification: {
            notificationType: 'ACTUAL',
            comparisonOperator: 'GREATER_THAN',
            threshold: 25,
            thresholdType: 'ABSOLUTE_VALUE',
          },
          subscribers: [
            {
              subscriptionType: 'EMAIL',
              address: alertEmail,
            },
          ],
        },
      ],
    });
  }
}
