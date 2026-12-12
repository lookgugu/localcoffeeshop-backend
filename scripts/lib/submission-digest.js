/**
 * The digest a reviewer copies from `review … show` into --expect-sha256, and
 * that `submission_reviews.payload_sha256` stores. It covers the submission id
 * and every reviewable content field, so a decision cannot be applied to (or
 * published from) different content than was reviewed. Status is excluded.
 *
 * Shared by scripts/review-submissions.js and scripts/publish-approved.js.
 * Changing this form invalidates digests printed by older versions, which
 * fails closed. tests/integration/review-submissions.test.js restates it
 * independently so a drift fails the build.
 *
 * @param {Object} row shop_submissions row with integer id/target_shop_id/created_at
 * @returns {string} lowercase hex SHA-256
 */

const crypto = require('crypto');

function payloadDigest(row) {
    return crypto.createHash('sha256').update(JSON.stringify([
        'lcs-shop-submission-v1', row.id, row.kind, row.target_shop_id, row.name, row.address, row.state,
        row.price_level, row.phone_number, row.website, row.description, row.language_code, row.created_at,
    ])).digest('hex');
}

module.exports = { payloadDigest };
