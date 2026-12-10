# Phase 2 — AWS changes for Storage and locked folders (M6)

Two changes in the console, about 10 minutes:

1. **S3 Inventory**: a daily list of every object in the bucket, with the Intelligent-Tiering tier each one is in. The Storage page reads it for its tiers and monthly cost.
2. **An updated policy** for the `memory-vault-app` user. It lets the app read the inventory setting for `aws:verify`, and delete files from locked folders. Deleting only adds a delete marker, as with Trash.

Until you make them, nothing breaks. The Storage page estimates the tiers from upload dates and says so. A locked-folder file deleted 30 days ago waits with a note, the way Trash items do.

Use your admin sign-in for the console, and check that the region selector says **Asia Pacific (Mumbai) ap-south-1**. `BUCKET` below means the bucket name from `S3_BUCKET` in `apps/api/.env`.

**Cost:** S3 Inventory costs $0.0028 per million objects listed. About 81,000 objects (originals, previews, older versions), listed once a day, come to under 1 cent a month. The reports are a few megabytes a day, under `system/inventory/`.

---

## 1. Turn on S3 Inventory

Open **https://s3.console.aws.amazon.com/s3/buckets/BUCKET?region=ap-south-1&tab=management** (replace `BUCKET`). Scroll to **Inventory configurations**, then choose **Create inventory configuration**.

1. **Inventory configuration name**: `vault-daily`. The app looks for this exact name.
2. **Inventory scope**:
   - Leave the prefix empty, so the whole bucket is listed.
   - Object versions: **Include all versions**. Older versions are what Object Lock keeps for 30 days after a delete, and they are part of the bill.
3. **Report details**:
   - Destination: **This account**.
   - Destination: **`s3://BUCKET/system/inventory`**. Choose **Browse S3**, pick the bucket, then type `/system/inventory` after its name.
   - The console says it will add a statement to the bucket policy that lets S3 write the report there. Leave that as it is.
4. **Frequency**: **Daily**.
5. **Output format**: **CSV**.
6. **Status**: **Enable**.
7. **Inventory report encryption**: **Enable**, with **Amazon S3 managed keys (SSE-S3)**.
8. **Additional metadata fields**: tick **Size**, **Last modified**, **Storage class** and **Intelligent-Tiering: Access tier**. Leave the others unticked.
9. Choose **Create**.

The first report arrives within 48 hours. After that a new one arrives every day, and the app reads it at noon India time (or when it next starts, if the laptop was off). Until then, the Storage page says "Estimated from upload dates".

> **If nothing arrives after 48 hours**: S3 may not be delivering into this bucket because of its Object Lock default retention. Deliver to a separate bucket instead:
>
> 1. Create a bucket `BUCKET-inventory` in ap-south-1, with Block Public Access on and Object Lock off.
> 2. Edit `vault-daily` and change its destination to `s3://BUCKET-inventory/system/inventory`.
> 3. In `apps/api/.env`, set `S3_INVENTORY_BUCKET=BUCKET-inventory`.
> 4. In the policy below, add `"arn:aws:s3:::BUCKET-inventory/*"` to `ObjectReadWrite`. Then add a statement allowing `s3:ListBucket` on `"arn:aws:s3:::BUCKET-inventory"`.

## 2. Update the app's policy

Open **https://console.aws.amazon.com/iam/home#/users/details/memory-vault-app?section=permissions**, choose the policy **memory-vault-app-access**, then **Edit** → **JSON**. Replace everything with the policy below. Replace `BUCKET` everywhere it appears and `QUEUE_ARN` once, as before. Then choose **Next** → **Save changes**.

What changes since M3:

- `DeleteAddsMarkersOnly` also covers `users/*/locked/*`, so files deleted from a locked folder can be removed after 30 days. Older versions stay locked for another 30 days, exactly as with Trash.
- `ReadBucketConfiguration` adds `s3:GetInventoryConfiguration`, so `aws:verify` can check step 1.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ObjectReadWrite",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:GetObjectAttributes",
        "s3:GetObjectTagging",
        "s3:GetObjectRetention",
        "s3:PutObject",
        "s3:PutObjectTagging",
        "s3:AbortMultipartUpload",
        "s3:ListMultipartUploadParts"
      ],
      "Resource": [
        "arn:aws:s3:::BUCKET/users/*",
        "arn:aws:s3:::BUCKET/system/*",
        "arn:aws:s3:::BUCKET/test/*"
      ]
    },
    {
      "Sid": "DeleteAddsMarkersOnly",
      "Effect": "Allow",
      "Action": "s3:DeleteObject",
      "Resource": [
        "arn:aws:s3:::BUCKET/users/*/inbox/*",
        "arn:aws:s3:::BUCKET/users/*/thumbs/*",
        "arn:aws:s3:::BUCKET/users/*/streams/*",
        "arn:aws:s3:::BUCKET/users/*/originals/*",
        "arn:aws:s3:::BUCKET/users/*/locked/*",
        "arn:aws:s3:::BUCKET/test/*"
      ]
    },
    {
      "Sid": "ListBucket",
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:ListBucketMultipartUploads"],
      "Resource": "arn:aws:s3:::BUCKET"
    },
    {
      "Sid": "ReadBucketConfiguration",
      "Effect": "Allow",
      "Action": [
        "s3:GetBucketLocation",
        "s3:GetBucketVersioning",
        "s3:GetBucketPublicAccessBlock",
        "s3:GetBucketOwnershipControls",
        "s3:GetEncryptionConfiguration",
        "s3:GetLifecycleConfiguration",
        "s3:GetBucketPolicy",
        "s3:GetBucketCORS",
        "s3:GetBucketNotification",
        "s3:GetIntelligentTieringConfiguration",
        "s3:GetBucketObjectLockConfiguration",
        "s3:GetInventoryConfiguration"
      ],
      "Resource": "arn:aws:s3:::BUCKET"
    },
    {
      "Sid": "ConsumeS3Events",
      "Effect": "Allow",
      "Action": [
        "sqs:ReceiveMessage",
        "sqs:DeleteMessage",
        "sqs:ChangeMessageVisibility",
        "sqs:GetQueueAttributes"
      ],
      "Resource": "QUEUE_ARN"
    },
    {
      "Sid": "NeverDestroyHistory",
      "Effect": "Deny",
      "Action": [
        "s3:DeleteObjectVersion",
        "s3:BypassGovernanceRetention",
        "s3:PutObjectRetention",
        "s3:PutObjectLegalHold",
        "s3:PutBucketObjectLockConfiguration",
        "s3:DeleteBucket",
        "s3:PutBucketVersioning",
        "s3:PutLifecycleConfiguration",
        "s3:PutBucketPolicy",
        "s3:DeleteBucketPolicy",
        "s3:PutBucketPublicAccessBlock"
      ],
      "Resource": ["arn:aws:s3:::BUCKET", "arn:aws:s3:::BUCKET/*"]
    }
  ]
}
```

The app still can't change the bucket policy. The statement S3 Inventory needs was added by the console in step 1, using your admin sign-in.

## 3. Check

`pnpm aws:verify` runs every AWS check. The new ones:

- `S3 Inventory "vault-daily": daily CSV of all versions, with access tiers`
- `S3 Inventory: a report has arrived in the last two days`. This one warns, rather than fails, until the first report arrives.
- `app user can delete locked-folder files, which only adds a delete marker`

Once a report has arrived, the Storage page's **Cloud storage** section says "From S3's own inventory of …", and the cost shows the real tiers.
