// Copyright (c) 2015-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {EgenHistory} from './egen_integration';
import {EGEN_MODULE_NAME, currentPath, isOwnPath, startEgenIntegration} from './egen_integration';

const HOST = 'https://core.example.org';

function stubHostOrigins(hostOrigins: unknown) {
    global.fetch = jest.fn().mockResolvedValue({json: () => Promise.resolve({hostOrigins})}) as unknown as typeof fetch;
}

function fakeHistory(): EgenHistory & {listeners: Array<() => void>; push: jest.Mock} {
    const listeners: Array<() => void> = [];
    return {
        location: {pathname: '/team/channels/town-square', search: '?x=1', hash: ''},
        push: jest.fn(),
        listen: jest.fn((listener: () => void) => {
            listeners.push(listener);
            return () => listeners.splice(listeners.indexOf(listener), 1);
        }),
        listeners,
    };
}

function fakeClient(overrides: Record<string, unknown> = {}) {
    const stopNavigation = jest.fn();
    const client = {
        connected: true,
        has: (id: string) => id === 'navigation',
        close: jest.fn(),
        navigation: {bind: jest.fn().mockResolvedValue(stopNavigation)},
        ...overrides,
    };
    return {client, stopNavigation, connect: jest.fn().mockResolvedValue(client)};
}

const waitFor = async (assertion: () => void) => {
    for (let attempt = 0; attempt < 50; attempt++) {
        try {
            assertion();
            return;
        } catch (error) {
            if (attempt === 49) {
                throw error;
            }
            // eslint-disable-next-line no-await-in-loop
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
    }
};

describe('startEgenIntegration', () => {
    it('does nothing outside an iframe', async () => {
        const {connect} = fakeClient();
        stubHostOrigins([HOST]);

        startEgenIntegration({history: fakeHistory(), connect: connect as never, embedded: false})();
        await Promise.resolve();

        expect(connect).not.toHaveBeenCalled();
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('does not connect when no Shell origin is published', async () => {
        const {connect} = fakeClient();
        stubHostOrigins([]);

        startEgenIntegration({history: fakeHistory(), connect: connect as never, embedded: true});
        await waitFor(() => expect(global.fetch).toHaveBeenCalled());
        await Promise.resolve();

        expect(connect).not.toHaveBeenCalled();
    });

    it('connects with its identity and asks for navigation only', async () => {
        const {client, connect} = fakeClient();
        stubHostOrigins([HOST]);

        startEgenIntegration({history: fakeHistory(), connect: connect as never, embedded: true});
        await waitFor(() => expect(client.navigation.bind).toHaveBeenCalled());

        expect(connect).toHaveBeenCalledWith({moduleName: EGEN_MODULE_NAME, hostOrigins: [HOST], capabilities: ['navigation']});
    });

    it('binds the router history in both directions, without a page reload', async () => {
        const {client, connect} = fakeClient();
        stubHostOrigins([HOST]);
        const history = fakeHistory();

        startEgenIntegration({history, connect: connect as never, embedded: true});
        await waitFor(() => expect(client.navigation.bind).toHaveBeenCalled());

        const binding = client.navigation.bind.mock.calls[0][0];
        expect(binding.current()).toBe('/team/channels/town-square?x=1');

        binding.go('/team/channels/off-topic');
        expect(history.push).toHaveBeenCalledWith('/team/channels/off-topic');

        const notify = jest.fn();
        const stopWatching = binding.watch(notify);
        history.listeners.forEach((listener) => listener());
        expect(notify).toHaveBeenCalledTimes(1);
        stopWatching();
        expect(history.listeners).toHaveLength(0);
    });

    it('never follows a path that leaves the app', async () => {
        const {client, connect} = fakeClient();
        stubHostOrigins([HOST]);
        const history = fakeHistory();

        startEgenIntegration({history, connect: connect as never, embedded: true});
        await waitFor(() => expect(client.navigation.bind).toHaveBeenCalled());

        const {go} = client.navigation.bind.mock.calls[0][0];
        go('https://evil.example.org/');
        go('//evil.example.org/x');
        go('javascript:alert(1)');
        expect(history.push).not.toHaveBeenCalled();
    });

    it('stays standalone when the Core refuses the connection', async () => {
        const {client, connect} = fakeClient({connected: false});
        stubHostOrigins([HOST]);

        startEgenIntegration({history: fakeHistory(), connect: connect as never, embedded: true});
        await waitFor(() => expect(connect).toHaveBeenCalled());
        await Promise.resolve();

        expect(client.navigation.bind).not.toHaveBeenCalled();
    });

    it('closes the client and stops navigation on cleanup, even when cleanup came first', async () => {
        const {client, connect, stopNavigation} = fakeClient();
        stubHostOrigins([HOST]);

        const stop = startEgenIntegration({history: fakeHistory(), connect: connect as never, embedded: true});
        await waitFor(() => expect(client.navigation.bind).toHaveBeenCalled());
        await Promise.resolve();
        stop();
        expect(stopNavigation).toHaveBeenCalled();
        expect(client.close).toHaveBeenCalled();

        const late = fakeClient();
        const stopEarly = startEgenIntegration({history: fakeHistory(), connect: late.connect as never, embedded: true});
        stopEarly();
        await Promise.resolve();
        await Promise.resolve();
        expect(late.client.navigation.bind).not.toHaveBeenCalled();
    });
});

describe('isOwnPath / currentPath', () => {
    it.each(['/', '/team/channels/town-square?x=1', '/admin_console'])('accepts %s', (path) => {
        expect(isOwnPath(path)).toBe(true);
    });

    it.each(['https://evil.example.org/', '//evil.example.org', 'javascript:alert(1)', '/\\evil.example.org', '/a\nb', 'team/x'])('refuses %j', (path) => {
        expect(isOwnPath(path)).toBe(false);
    });

    it('reports path and query, not the hash', () => {
        expect(currentPath({...fakeHistory(), location: {pathname: '/a', search: '?b=1', hash: '#c'}})).toBe('/a?b=1');
    });
});
