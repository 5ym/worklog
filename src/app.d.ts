// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces

/// <reference types="bun" />

import type { SessionUser } from '#lib/server/auth.js';

declare global {
	namespace App {
		interface Locals {
			user: SessionUser | null;
		}
		// interface Error {}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
