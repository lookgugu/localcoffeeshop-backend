/**
 * Unit tests — src/lib/zip-states.js
 */

const { zipState } = require('../../../src/lib/zip-states');

describe('zipState', () => {
    it.each([
        ['02139', 'MA'], ['78701', 'TX'], ['04101', 'ME'], ['10001', 'NY'], ['00501', 'NY'],
        ['00716', 'PR'], ['00901', 'PR'], ['20003', 'DC'], ['20500', 'DC'], ['56901', 'DC'],
        ['20101', 'VA'], ['20601', 'MD'], ['88510', 'TX'], ['89101', 'NV'], ['96813', 'HI'],
        ['99501', 'AK'], ['05501', 'MA'], ['05601', 'VT'], ['39801', 'GA'], ['32099', 'FL'],
    ])('%s is in %s', (zip, state) => {
        expect(zipState(zip)).toBe(state);
    });

    it('accepts ZIP+4', () => {
        expect(zipState('02139-4307')).toBe('MA');
    });

    it.each(['00100', '00801', '09001', '34001', '96201', '96910', '1234', '123456', 'abcde', '', null])(
        'returns null for %p (unassigned, military, other territories, or not a ZIP)',
        (zip) => {
            expect(zipState(zip)).toBeNull();
        },
    );
});
