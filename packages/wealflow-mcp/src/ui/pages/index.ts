import type { PageDefinition } from '../registry.ts';
import { CHECK_PAGE } from './check.ts';
import { CLIENT_PAGE } from './client.ts';
import { EDIT_PAGE } from './edit.ts';
import { FAMILY_PAGE } from './family.ts';
import { HELLO_PAGE } from './hello.ts';
import { MATCH_PAGE } from './match.ts';
import { NEW_CLIENT_PAGE } from './new-client.ts';
import { TODAY_PAGE } from './today.ts';

// Every WealFlow page, one entry each. A new page = a new file in this folder + one line here.
export const PAGES: readonly PageDefinition[] = [HELLO_PAGE, TODAY_PAGE, CLIENT_PAGE, FAMILY_PAGE, CHECK_PAGE, EDIT_PAGE, NEW_CLIENT_PAGE, MATCH_PAGE];
