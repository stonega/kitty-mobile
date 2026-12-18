import type { SelectedWindow } from '../types/kitty';

export type NotificationTarget = { profileId?: string; selected: SelectedWindow };

export function notificationProfile(target: NotificationTarget, profiles: { id: string }[]) {
  // Old notifications have no profile id. Only open an unambiguous target.
  if (target.profileId === undefined) return profiles.length === 1 ? profiles[0].id : null;
  return profiles.find(profile => profile.id === target.profileId)?.id ?? null;
}
