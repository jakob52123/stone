#!/usr/bin/env node
// Offline stand-in for the stdin/stdout protocol of the copy and reply CLIs.
let input = '';
for await (const chunk of process.stdin) input += chunk;
if (input.includes('<USER_COMMENT>')) {
  console.log(
    JSON.stringify({ decision: 'reply', text: '雾散开的时候最安静。', reason: '回应片中细节' }),
  );
} else {
  const names = JSON.parse(input.match(/严格按 (\[[^\n]+?\]) 各一项/)?.[1] ?? '[]');
  console.log(
    JSON.stringify({
      targets: names.map((platform) => ({
        platform,
        title: '一阵风吹开山间晨雾',
        desc: '远处的山脊慢慢露了出来。',
        tags: ['山间', '清晨', '山风', '晨雾', '远山'].slice(0, platform === 'kuaishou' ? 3 : 5),
        platformExtra: {},
      })),
    }),
  );
}
