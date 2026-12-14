import { describe, it, expect, afterEach, mock } from 'bun:test';
import { verifyTurnstileToken, requestRemoteIp } from '../turnstile';

const originalFetch = globalThis.fetch;

afterEach(() => {
    globalThis.fetch = originalFetch;
});

function mockFetchResponse(body: unknown, status = 200) {
    globalThis.fetch = mock(async () =>
        new Response(JSON.stringify(body), {
            status,
            headers: { 'Content-Type': 'application/json' },
        }),
    ) as unknown as typeof fetch;
}

describe('verifyTurnstileToken', () => {
    it('returns success when siteverify accepts the token', async () => {
        mockFetchResponse({ success: true });

        const result = await verifyTurnstileToken('token-123', 'secret-123');

        expect(result.success).toBe(true);
        expect(result.errorCodes).toBeUndefined();
    });

    it('returns failure and error codes when the token is rejected', async () => {
        mockFetchResponse({ success: false, 'error-codes': ['invalid-input-response'] });

        const result = await verifyTurnstileToken('bad-token', 'secret-123');

        expect(result.success).toBe(false);
        expect(result.errorCodes).toEqual(['invalid-input-response']);
    });

    it('treats non-2xx responses as failures', async () => {
        mockFetchResponse({ success: false }, 503);

        const result = await verifyTurnstileToken('token-123', 'secret-123');

        expect(result.success).toBe(false);
        expect(result.errorCodes).toEqual(['turnstile-bad-response']);
    });

    it('treats network errors as failures', async () => {
        globalThis.fetch = mock(async () => {
            throw new TypeError('network down');
        }) as unknown as typeof fetch;

        const result = await verifyTurnstileToken('token-123', 'secret-123');

        expect(result.success).toBe(false);
        expect(result.errorCodes).toEqual(['turnstile-network-error']);
    });

    it('sends the secret, token, and remote ip in the request body', async () => {
        let capturedBody: Record<string, string> | undefined;
        globalThis.fetch = mock(async (_url: unknown, init: RequestInit) => {
            capturedBody = JSON.parse(init.body as string);
            return new Response(JSON.stringify({ success: true }), { status: 200 });
        }) as unknown as typeof fetch;

        await verifyTurnstileToken('token-123', 'secret-123', '203.0.113.7');

        expect(capturedBody).toEqual({
            secret: 'secret-123',
            response: 'token-123',
            remoteip: '203.0.113.7',
        });
    });

    it('omits remoteip when not provided', async () => {
        let capturedBody: Record<string, string> | undefined;
        globalThis.fetch = mock(async (_url: unknown, init: RequestInit) => {
            capturedBody = JSON.parse(init.body as string);
            return new Response(JSON.stringify({ success: true }), { status: 200 });
        }) as unknown as typeof fetch;

        await verifyTurnstileToken('token-123', 'secret-123');

        expect(capturedBody).toEqual({
            secret: 'secret-123',
            response: 'token-123',
        });
    });
});

describe('requestRemoteIp', () => {
    function makeRequest(headers: Record<string, string>) {
        return new Request('https://example.com/api/comment/1', { headers });
    }

    it('prefers cf-connecting-ip', () => {
        const request = makeRequest({
            'cf-connecting-ip': '203.0.113.7',
            'x-real-ip': '198.51.100.1',
            'x-forwarded-for': '192.0.2.1',
        });

        expect(requestRemoteIp(request)).toBe('203.0.113.7');
    });

    it('falls back to x-real-ip', () => {
        const request = makeRequest({ 'x-real-ip': '198.51.100.1' });

        expect(requestRemoteIp(request)).toBe('198.51.100.1');
    });

    it('falls back to the first x-forwarded-for entry', () => {
        const request = makeRequest({ 'x-forwarded-for': '192.0.2.1, 198.51.100.2' });

        expect(requestRemoteIp(request)).toBe('192.0.2.1');
    });

    it('returns undefined when no ip headers exist', () => {
        const request = makeRequest({});

        expect(requestRemoteIp(request)).toBeUndefined();
    });
});