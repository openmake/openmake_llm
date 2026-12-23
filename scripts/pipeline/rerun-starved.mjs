#!/usr/bin/env node
// 러너를 받지 못해 끝난 필수 검사를 다시 돌린다. 시험이 실패한 실행은 건드리지 않는다.
import { execFileSync } from 'node:child_process';
import { isEntrypoint } from '../ci/entrypoint.mjs';
import { neverStarted } from './github.mjs';

export function rerunStarved(gh, repo, runId) {
    const { jobs } = JSON.parse(gh(['api', `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`]));
    if (!neverStarted(jobs)) {
        console.log(`Run ${runId} did start; its failure is for people to read`);
        return false;
    }
    gh(['api', '--method', 'POST', `repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`]);
    console.log(`Run ${runId} never got a runner; running it again`);
    return true;
}
if (isEntrypoint(import.meta.url)) {
    const { GITHUB_REPOSITORY, RUN_ID } = process.env;
    if (!/^[\w.-]+\/[\w.-]+$/.test(GITHUB_REPOSITORY ?? '') || !/^\d+$/.test(RUN_ID ?? '')) {
        throw new Error('GITHUB_REPOSITORY and RUN_ID are required');
    }
    rerunStarved(args => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }), GITHUB_REPOSITORY, RUN_ID);
}
