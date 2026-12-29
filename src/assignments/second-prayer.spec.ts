import { secondAfter } from './second-prayer';
import { AssignmentStatus } from '../common/enums/assignment-status.enum';

const row = (partKey: string, over: Record<string, unknown> = {}): any => ({
  id: partKey,
  partKey,
  weekStartDate: '2027-01-04',
  status: AssignmentStatus.PUBLISHED,
  publisherId: null,
  speakerName: null,
  secondPublisherId: null,
  ...over,
});
const guest = row('public_talk_speaker', { speakerName: 'Guest' });
const ours = row('public_talk_speaker', { publisherId: 'own' });
const nobody = row('public_talk_speaker');
const prayer = (publisherId: string | null, secondPublisherId: string | null) =>
  row('weekend_closing_prayer', { publisherId, secondPublisherId });
const after = (rows: any[], by: 'talk' | 'prayer') => {
  const n = secondAfter(rows, by);
  return n && [n.publisherId, n.secondPublisherId];
};

describe('the second brother goes with the guest (R-88)', () => {
  it('is remembered as the second when he is chosen behind a guest', () => {
    expect(after([guest, prayer('b', null)], 'prayer')).toEqual(['b', 'b']);
    expect(after([guest, prayer('c', 'b')], 'prayer')).toEqual(['c', 'c']);
    expect(after([guest, prayer('b', 'b')], 'talk')).toBeNull();
  });
  it('is taken off when one of ours speaks, also with «nobody» in between', () => {
    expect(after([nobody, prayer('b', 'b')], 'talk')).toBeNull();
    expect(after([ours, prayer('b', 'b')], 'talk')).toEqual([null, 'b']);
  });
  it('comes back with the guest', () => {
    expect(after([guest, prayer(null, 'b')], 'talk')).toEqual(['b', 'b']);
  });
  it('emptied by hand he does not come back', () => {
    expect(after([guest, prayer(null, 'b')], 'prayer')).toEqual([null, null]);
    expect(after([ours, prayer(null, 'b')], 'prayer')).toEqual([null, null]);
  });
  it('taken off by hand while nobody speaks, he does not come with the next guest', () => {
    expect(after([nobody, prayer(null, 'b')], 'prayer')).toEqual([null, null]);
    expect(after([guest, prayer(null, null)], 'talk')).toBeNull();
    expect(after([nobody, prayer('c', 'b')], 'prayer')).toEqual(['c', null]);
    expect(after([nobody, prayer('b', 'b')], 'prayer')).toBeNull();
  });
  it('a brother named beside our own speaker on purpose stays', () => {
    expect(after([ours, prayer('b', null)], 'talk')).toBeNull();
    expect(after([ours, prayer('b', 'b')], 'prayer')).toEqual(['b', null]);
  });
  it('the second brother himself gives the talk: he prays, nothing is taken', () => {
    expect(after([ours, prayer('own', 'own')], 'talk')).toBeNull();
  });
  it('the overseer’s visit, a cancelled line and old weeks are left alone', () => {
    expect(
      after([ours, prayer('b', 'b'), row('co_concluding_talk')], 'talk'),
    ).toBeNull();
    expect(
      after(
        [{ ...ours, status: AssignmentStatus.CANCELLED }, prayer('b', 'b')],
        'talk',
      ),
    ).toBeNull();
  });
});
