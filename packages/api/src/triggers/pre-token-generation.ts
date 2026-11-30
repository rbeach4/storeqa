import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import type { PreTokenGenerationV2TriggerHandler } from 'aws-lambda';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE = process.env.DYNAMODB_TABLE_NAME!;

export const handler: PreTokenGenerationV2TriggerHandler = async (event) => {
  const sub = event.request.userAttributes['sub'];

  const { Item } = await client.send(
    new GetCommand({
      TableName: TABLE,
      Key: { pk: `COGNITO_USER#${sub}`, sk: '#META' },
    }),
  );

  const orgId: string = Item?.orgId ?? '';
  const role: string = Item?.role ?? 'tester';
  const storeIds: string[] = Item?.storeIds ?? [];

  event.response.claimsAndScopeOverrideDetails = {
    idTokenGeneration: {
      claimsToAddOrOverride: {
        'custom:orgId': orgId,
        'custom:role': role,
        'custom:storeIds': JSON.stringify(storeIds),
      },
      claimsToSuppress: [],
    },
    accessTokenGeneration: {
      claimsToAddOrOverride: {
        'custom:orgId': orgId,
        'custom:role': role,
        'custom:storeIds': JSON.stringify(storeIds),
      },
      claimsToSuppress: [],
      scopesToAdd: [],
      scopesToSuppress: [],
    },
  };

  return event;
};
