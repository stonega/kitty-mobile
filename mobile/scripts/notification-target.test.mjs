import assert from 'node:assert/strict';
import test from 'node:test';
import { notificationProfile } from '../src/lib/notificationTarget.ts';

test('notifications select their originating profile and ignore deleted profiles', () => {
  const profiles = [{ id: 'work' }, { id: 'home' }];
  assert.equal(notificationProfile({ profileId: 'home' }, profiles), 'home');
  assert.equal(notificationProfile({ profileId: 'deleted' }, profiles), null);
});

test('a legacy notification cannot guess between computers', () => {
  assert.equal(notificationProfile({}, []), null);
  assert.equal(notificationProfile({}, [{ id: 'work' }]), 'work');
  assert.equal(notificationProfile({}, [{ id: 'work' }, { id: 'home' }]), null);
});
