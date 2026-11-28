import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import type { PrismaClient } from '@daibilet/db';

import { createAdminAdmissionProductsRouteHandler } from './admin-admission-products-handler.js';
import type { RouteContext } from './routing.js';

test('serves one AdmissionProduct with editable taxonomy and validity fields', async () => {
  const row = productRow();
  let capturedId = '';
  const handler = createAdminAdmissionProductsRouteHandler({
    prisma: {
      admissionProduct: {
        async findUnique(args: { where: { id: string } }) {
          capturedId = args.where.id;
          return row;
        },
      },
      category: { async findMany() { return [{ id: 'category-1', slug: 'culture', title: 'Культура' }]; } },
      subcategory: { async findMany() { return []; } },
    } as unknown as PrismaClient,
    invalidatePublicCaches() {},
  });
  const response = createMockResponse();

  const handled = await handler(createRouteContext('GET', '/api/admin/admission-products/admission-1', response));
  const payload = JSON.parse(response.body);

  assert.equal(handled, true);
  assert.equal(capturedId, 'admission-1');
  assert.equal(payload.item.validFrom, '2026-12-01');
  assert.equal(payload.item.validTo, '2027-01-15');
  assert.equal(payload.categories[0].title, 'Культура');
  assert.equal('payload' in payload.item, false);
});

test('returns 404 for a missing AdmissionProduct detail', async () => {
  const handler = createAdminAdmissionProductsRouteHandler({
    prisma: {
      admissionProduct: { async findUnique() { return null; } },
      category: { async findMany() { return []; } },
      subcategory: { async findMany() { return []; } },
    } as unknown as PrismaClient,
    invalidatePublicCaches() {},
  });
  const response = createMockResponse();

  const handled = await handler(createRouteContext('GET', '/api/admin/admission-products/missing', response));

  assert.equal(handled, true);
  assert.equal(response.statusCode, 404);
  assert.equal(JSON.parse(response.body).error, 'admission_product_not_found');
});

function productRow() {
  return {
    id: 'admission-1',
    slug: 'museum-entry',
    title: 'Входной билет в музей',
    type: 'MUSEUM_ENTRY',
    status: 'PUBLISHED',
    categoryId: 'category-1',
    primarySubcategoryId: null,
    validityMode: 'FIXED_WINDOW',
    validFrom: new Date('2026-12-01T00:00:00.000Z'),
    validTo: new Date('2027-01-15T00:00:00.000Z'),
    validDaysAfterPurchase: null,
    salesStartsAt: null,
    salesEndsAt: null,
    updatedAt: new Date('2026-11-29T00:00:00.000Z'),
    category: { id: 'category-1', slug: 'culture', title: 'Культура' },
    primarySubcategory: null,
    city: { title: 'Москва', slug: 'moskva' },
    venue: { title: 'Музей', slug: 'museum' },
  };
}

function createRouteContext(method: string, pathname: string, response: MockResponse): RouteContext {
  const url = new URL(pathname, 'http://127.0.0.1');
  return {
    request: Readable.from([]) as RouteContext['request'],
    response: response as unknown as RouteContext['response'],
    url,
    pathname: url.pathname,
    method,
    route: `${method} ${url.pathname}`,
    searchParams: url.searchParams,
  };
}

function createMockResponse(): MockResponse {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(statusCode: number, headers: Record<string, string>) {
      this.statusCode = statusCode;
      this.headers = headers;
    },
    end(body?: string) {
      this.body = body || '';
    },
  };
}

interface MockResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  writeHead(statusCode: number, headers: Record<string, string>): void;
  end(body?: string): void;
}
