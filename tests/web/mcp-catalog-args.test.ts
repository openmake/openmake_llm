import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasMissingRequired,
  installTarget,
  mapTemplate,
  type ApiCatalogTemplate,
} from '../../apps/web/addons/mcp-runtime/pages/mcp-catalog-fields';

// connectors-pack/mcp-catalog.json 의 mcp-filesystem 과 같은 모양(argsSchema required root_path)
const filesystem: ApiCatalogTemplate = {
  id: 'mcp-filesystem',
  display_name: 'Filesystem (sandbox)',
  transport_type: 'stdio',
  args_schema: {
    required: ['root_path'],
    properties: { root_path: { title: '루트 디렉토리', description: '사용자 sandbox 안의 상대경로' } },
  },
};

test('args_schema 의 required 항목이 필수 argField 로 만들어진다', () => {
  const e = mapTemplate(filesystem);
  assert.equal(e.argFields.length, 1);
  assert.deepEqual(e.argFields[0], {
    key: 'root_path',
    title: '루트 디렉토리',
    description: '사용자 sandbox 안의 상대경로',
    required: true,
  });
});

test('argFields 는 필수 먼저, 선택이 뒤', () => {
  const e = mapTemplate({
    ...filesystem,
    args_schema: { required: ['b'], properties: { a: {}, b: {} } },
  });
  assert.deepEqual(e.argFields.map((f) => [f.key, f.required]), [['b', true], ['a', false]]);
});

test('이름과 채운 인자만 설치할 것에 실린다', () => {
  const e = mapTemplate({ ...filesystem, args_schema: { properties: { root_path: {}, depth: {} } } });
  assert.deepEqual(installTarget(e, { root_path: 'x', depth: ' ' }, 'fs'), { template: { id: 'mcp-filesystem', name: 'fs', args: { root_path: 'x' } } });
  assert.deepEqual(installTarget(e, {}, 'fs'), { template: { id: 'mcp-filesystem', name: 'fs' } });
});

test('필수 arg 가 비면 설치가 잠긴다', () => {
  const e = mapTemplate(filesystem);
  assert.equal(hasMissingRequired(e.argFields, {}), true);
  assert.equal(hasMissingRequired(e.argFields, { root_path: ' ' }), true);
  assert.equal(hasMissingRequired(e.argFields, { root_path: 'docs' }), false);
});
