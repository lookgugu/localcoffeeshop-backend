const { sameLogin } = require('../../../scripts/lib/reviewer-login');

describe('sameLogin (backend #36)', () => {
    const app = 'postgresql://lcs_api:secret@db.example.com:25060/localcoffeeshop';

    it.each([
        ['the identical URL', app],
        ['an added sslmode', `${app}?sslmode=require`],
        ['reordered query parameters', 'postgresql://lcs_api:secret@db.example.com:25060/localcoffeeshop?b=2&a=1'],
        ['another password', 'postgresql://lcs_api:other@db.example.com:25060/localcoffeeshop'],
        ['host case and postgres:// scheme', 'postgres://lcs_api:secret@DB.Example.com:25060/localcoffeeshop'],
    ])('treats %s as the same login', (_, url) => {
        expect(sameLogin(url, app)).toBe(true);
    });

    it('fills in the default port and the user-named database', () => {
        expect(sameLogin('postgresql://u:p@h/u', 'postgresql://u:p@h:5432')).toBe(true);
    });

    it.each([
        ['another user', 'postgresql://lcs_review:secret@db.example.com:25060/localcoffeeshop'],
        ['another database', 'postgresql://lcs_api:secret@db.example.com:25060/other'],
        ['another port', 'postgresql://lcs_api:secret@db.example.com:5432/localcoffeeshop'],
    ])('treats %s as a different login', (_, url) => {
        expect(sameLogin(url, app)).toBe(false);
    });

    it('falls back to exact comparison for unparseable values', () => {
        expect(sameLogin('not a url', 'not a url')).toBe(true);
        expect(sameLogin('not a url', app)).toBe(false);
    });
});
