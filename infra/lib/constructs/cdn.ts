import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';

export interface CdnConstructProps {
  env: 'dev' | 'prod';
  widgetBucket: s3.IBucket;
}

export class CdnConstruct extends Construct {
  public readonly distribution: cloudfront.Distribution;

  constructor(scope: Construct, id: string, props: CdnConstructProps) {
    super(scope, id);
    const { widgetBucket } = props;

    // Long-lived cache policy for versioned widget files (1-year TTL)
    const widgetCachePolicy = new cloudfront.CachePolicy(this, 'WidgetCachePolicy', {
      cachePolicyName: `widget-long-ttl-${props.env}`,
      comment: 'Long TTL for versioned widget JS assets',
      defaultTtl: cdk.Duration.days(365),
      maxTtl: cdk.Duration.days(365),
      minTtl: cdk.Duration.days(1),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
    });

    // CloudFront distribution with OAC for widget S3 bucket
    // The app Lambda origin will be added in Step 2c.
    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultBehavior: {
        // S3BucketOrigin.withOriginAccessControl uses OAC (CDK v2.278+)
        origin: origins.S3BucketOrigin.withOriginAccessControl(widgetBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: widgetCachePolicy,
        compress: true,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        cachedMethods: cloudfront.CachedMethods.CACHE_GET_HEAD,
      },
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      enableIpv6: true,
    });
  }
}
