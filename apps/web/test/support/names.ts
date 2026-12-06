import type { Person } from './world';

/**
 * A person's name as the app and the database show it to others: without the role in brackets ("Kavita (GM)" is
 * "Kavita"). Tests take a name from the world's people through this rather than typing it in, so a rename in
 * world.ts carries through. Only a type is imported, so the browser journeys can use it too.
 */
export const plain = (p: Pick<Person, 'name'>) => p.name.replace(/ \(.+\)$/, '');
