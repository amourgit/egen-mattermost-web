// Copyright (c) 2015-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {connectToEgen} from '@egen-civitas/esm-embed-client';

/** Stable identity of the app for the EGEN Core: operator approvals and the SDK client name are keyed on it. */
export const EGEN_MODULE_NAME = '@civitas/esm-chat-app';

/**
 * What the app asks of the Core. Navigation only: Mattermost keeps the user's language, theme and notifications
 * in the user's own preferences on the server, and answers for them itself. The operator approves a ceiling;
 * a refusal is handled without error.
 */
const CAPABILITIES = ['navigation'] as const;

/** Where the edge publishes the Shell origins allowed to embed the app (EGEN_FRAME_ANCESTORS). */
const HOST_ORIGINS_URL = '/egen-host-origins.json';

/** The part of `history` (v4) the integration uses. */
export type EgenHistory = {
    location: {pathname: string; search: string; hash: string};
    push: (path: string) => void;
    listen: (listener: () => void) => () => void;
};

export type EgenIntegrationOptions = {
    history: EgenHistory;
    connect?: typeof connectToEgen;
    embedded?: boolean;
};

async function loadHostOrigins(): Promise<string[]> {
    try {
        const response = await fetch(HOST_ORIGINS_URL, {cache: 'no-store'});
        const body = (await response.json()) as {hostOrigins?: unknown};
        return Array.isArray(body.hostOrigins) ? body.hostOrigins.filter((origin): origin is string => typeof origin === 'string') : [];
    } catch {
        return [];
    }
}

/**
 * A path the Core asks the app to open is followed only if it stays inside the app: absolute path, no
 * protocol-relative form, no backslash tricks, no control characters.
 */
export function isOwnPath(path: string): boolean {
    return path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') && !/[\u0000-\u001f]/.test(path);
}

export function currentPath(history: EgenHistory): string {
    return `${history.location.pathname}${history.location.search}`;
}

/**
 * Connects the app to the EGEN Core through the embed SDK (protocol v2). It does nothing outside an iframe, so a
 * standalone Mattermost is unchanged. Returns a function that undoes everything.
 *
 * Navigation: the Core's address bar and the app's show the same page, in both directions, through the app's own
 * router history (no page reload). Identity, rights and API calls deliberately do not go through the Core: the
 * user signs in to Mattermost itself.
 */
export function startEgenIntegration({
    history,
    connect = connectToEgen,
    embedded = window.self !== window.top,
}: EgenIntegrationOptions): () => void {
    if (!embedded) {
        return () => {};
    }

    let cancelled = false;
    let stopNavigation: (() => void) | undefined;
    let close: (() => void) | undefined;

    (async () => {
        const hostOrigins = await loadHostOrigins();

        // Embedded without a published origin: there is no Core to talk to.
        if (cancelled || hostOrigins.length === 0) {
            return;
        }

        const egen = await connect({moduleName: EGEN_MODULE_NAME, hostOrigins, capabilities: [...CAPABILITIES]});
        if (cancelled) {
            egen.close();
            return;
        }
        close = () => egen.close();
        if (!egen.connected || !egen.has('navigation')) {
            return;
        }

        const stop = await egen.navigation.bind({
            current: () => currentPath(history),
            go: (path: string) => {
                if (isOwnPath(path)) {
                    history.push(path);
                }
            },
            watch: (notify: () => void) => history.listen(() => notify()),
            title: () => document.title,
        });
        if (cancelled) {
            stop();
        } else {
            stopNavigation = stop;
        }
    })();

    return () => {
        cancelled = true;
        stopNavigation?.();
        close?.();
    };
}
