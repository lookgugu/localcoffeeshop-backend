/**
 * Checks that the operator CLIs (review-submissions, publish-approved) run as
 * a reviewer login, never as the API's (backend #36).
 */

const DEFAULT_PORT = '5432';

function loginOf(databaseUrl) {
    const url = new URL(databaseUrl);
    const user = decodeURIComponent(url.username);
    return {
        user,
        host: url.hostname.toLowerCase(),
        port: url.port || DEFAULT_PORT,
        // libpq connects to the database named after the user when the URL names none.
        database: decodeURIComponent(url.pathname.replace(/^\//, '')) || user,
    };
}

/**
 * Whether two Postgres URLs log in as the same user to the same database,
 * whatever their password, query parameters (sslmode, …) or spelling. A
 * different host name for the same server still gets through: the privilege
 * check below is what catches that.
 */
function sameLogin(a, b) {
    let x;
    let y;
    try {
        x = loginOf(a);
        y = loginOf(b);
    } catch {
        return a === b;
    }
    return x.user === y.user && x.host === y.host && x.port === y.port && x.database === y.database;
}

/**
 * Least privilege, checked rather than assumed: the login must hold exactly
 * the reviewer's capabilities. A superuser, the table owner (doadmin, which
 * ran the migrations) or an lcs_app member would hold more, so it is refused
 * even though it could do the job. Returns the reason to refuse, or null.
 *
 * @param {(sql: string) => Promise<Object[]>} query rows of a query on the session
 */
async function reviewerLoginProblem(query) {
    const [p] = await query(`SELECT
        current_user AS login,
        has_table_privilege('shop_submissions', 'SELECT') AS read_submissions,
        has_column_privilege('shop_submissions', 'status', 'UPDATE') AS update_status,
        has_table_privilege('submission_reviews', 'SELECT') AS read_reviews,
        has_table_privilege('submission_reviews', 'INSERT') AS append_reviews,
        has_table_privilege('shop_submissions', 'INSERT') AS insert_submissions,
        has_table_privilege('shop_submissions', 'DELETE') AS delete_submissions,
        has_column_privilege('shop_submissions', 'name', 'UPDATE') AS update_content,
        has_table_privilege('submission_reviews', 'UPDATE') AS update_reviews,
        has_table_privilege('submission_reviews', 'DELETE') AS delete_reviews,
        COALESCE(has_table_privilege(to_regclass('public.idempotency_keys'), 'SELECT'), false) AS read_idempotency`);
    const missing = ['read_submissions', 'update_status', 'read_reviews', 'append_reviews'].filter((k) => !p[k]);
    if (missing.length > 0) {
        return `login ${JSON.stringify(p.login)} lacks lcs_reviewer privileges (${missing.join(', ')}); grant it the lcs_reviewer role`;
    }
    const excess = ['insert_submissions', 'delete_submissions', 'update_content', 'update_reviews', 'delete_reviews', 'read_idempotency']
        .filter((k) => p[k]);
    if (excess.length > 0) {
        return `login ${JSON.stringify(p.login)} has more than lcs_reviewer privileges (${excess.join(', ')}); `
            + 'use a dedicated reviewer login, never the owner, a superuser or the app\'s lcs_app login';
    }
    return null;
}

module.exports = { sameLogin, reviewerLoginProblem };
