// A repo's Vercel project and first production deployment, for new-project.mjs (--vercel).
// Every call to Vercel is here. The token only ever goes in the Authorization header: errors
// carry the call's path, the status and Vercel's own message, with the token cut out of it.

const API = 'https://api.vercel.com';
const WAITING = ['QUEUED', 'INITIALIZING', 'BUILDING'];

export class VercelError extends Error {
    constructor(message, { status, link } = {}) {
        super(message);
        this.status = status;
        this.link = link; // where a person can see what happened
    }
}

/** The address people use: a custom domain if there is one, else the shortest *.vercel.app. */
export function production_url(domains) {
    const names = domains
        .filter(d => d.verified && !d.redirect && !d.gitBranch && !d.customEnvironmentId)
        .map(d => d.name);
    const own = names.filter(n => !n.endsWith('.vercel.app'));
    const [name] = (own.length ? own : names).sort((a, b) => a.length - b.length);
    return name ? `https://${name}` : null;
}

/** Whether a Vercel project is linked to this GitHub repo (by id, which survives a rename). */
export function linked_to(project, { full, repo_id }) {
    const l = project.link;
    if (l?.type !== 'github') return false;
    if (l.repoId && repo_id) return Number(l.repoId) === Number(repo_id);
    return `${l.org}/${l.repo}`.toLowerCase() === full.toLowerCase();
}

/**
 * Finds or makes the project `name` in `team`, linked to the GitHub repo `full`, and makes sure
 * `branch` has been deployed to production. Resolves to the production URL (null on a dry run
 * that has none yet); throws a VercelError otherwise. Never relinks a project, sets no
 * environment variables and no domain. `did` and `ok` report what it does and what was there.
 */
export async function ensure_vercel(o) {
    const { token, team, name, full, repo_id, branch, dry = false, did, ok } = o;
    const { fetch: f = fetch, now = Date.now, limit_ms = 10 * 60_000 } = o;
    const sleep = o.sleep || (ms => new Promise(r => setTimeout(r, ms)));
    const clean = s => String(s).replaceAll(token, '***').replace(/\s+/g, ' ').slice(0, 300);
    const dashboard = `https://vercel.com/${team}/${name}`;

    async function call(method, path, { query = {}, body } = {}) {
        const url = `${API}${path}?${new URLSearchParams({ slug: team, ...query })}`;
        let res;
        try {
            res = await f(url, {
                method,
                headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                body: body && JSON.stringify(body),
                redirect: 'error',
                signal: AbortSignal.timeout(30_000)
            });
        } catch (e) {
            throw new VercelError(`${method} ${path}: ${clean(e.message)}`, { link: dashboard });
        }
        const data = await res.json().catch(() => null);
        if (res.ok && data) return data;
        const why = clean(data?.error?.message || 'no reason given');
        throw new VercelError(`${method} ${path}: ${res.status} ${why}`, {
            status: res.status,
            link: dashboard
        });
    }

    let project = await call('GET', `/v9/projects/${encodeURIComponent(name)}`).catch(e => {
        if (e.status === 404) return null;
        throw e;
    });
    if (!project) {
        did(`create the Vercel project ${team}/${name}, linked to ${full}`);
        if (dry) {
            did(`deploy ${branch} to production`);
            return null;
        }
        project = await call('POST', '/v11/projects', {
            body: { name, framework: 'nextjs', gitRepository: { type: 'github', repo: full } }
        });
    }
    if (!linked_to(project, { full, repo_id })) {
        const to = project.link ? `${project.link.org}/${project.link.repo}` : 'no repo';
        throw new VercelError(
            `the Vercel project ${team}/${name} is linked to ${to}, not ${full}; left alone`,
            { link: `${dashboard}/settings/git` }
        );
    }
    if (project.link.productionBranch && project.link.productionBranch !== branch) {
        throw new VercelError(
            `the Vercel project's production branch is ${project.link.productionBranch}, not ${branch}`,
            { link: `${dashboard}/settings/environments` }
        );
    }
    const site = async () => {
        const { domains } = await call('GET', `/v9/projects/${project.id}/domains`);
        const url = production_url(domains || []);
        if (!url) throw new VercelError('the project has no production address', { link: dashboard });
        return url;
    };

    // A finished build doesn't show that the address serves it. No token here: it's the public site
    const answers = async url =>
        (await f(url, { signal: AbortSignal.timeout(30_000) }).catch(() => null))?.status === 200;

    const { deployments } = await call('GET', '/v7/deployments', {
        query: { projectId: project.id, target: 'production', limit: '20' }
    });
    const state = d => d.readyState || d.state;
    if (deployments.some(d => state(d) === 'READY')) {
        const url = await site();
        if (!(await answers(url))) {
            await sleep(5000); // once more, in case it was a hiccup
            if (!(await answers(url))) {
                throw new VercelError(`it's deployed, but ${url} doesn't answer 200`, { link: dashboard });
            }
        }
        ok(`${team}/${name} is live: ${url}`);
        return url;
    }
    let id = deployments.find(d => WAITING.includes(state(d)))?.uid;
    if (id) ok('a production deployment is under way');
    else did(`deploy ${branch} to production`);
    if (dry) return null;
    id ||= (
        await call('POST', '/v13/deployments', {
            query: { skipAutoDetectionConfirmation: '1' },
            body: {
                name,
                project: project.id,
                target: 'production',
                gitSource: { type: 'github', repoId: repo_id, ref: branch }
            }
        })
    ).id;

    const end = now() + limit_ms;
    const wait = async link => {
        if (now() >= end) {
            throw new VercelError(`not live after ${Math.round(limit_ms / 60_000)} minutes`, { link });
        }
        await sleep(5000);
    };
    let link = dashboard;
    for (;;) {
        // A hiccup while waiting isn't a failed deployment
        const d = await call('GET', `/v13/deployments/${id}`).catch(e => {
            if (e.status && e.status < 500 && e.status !== 429) throw e;
            return {};
        });
        link = d.inspectorUrl || link;
        if (d.readyState === 'READY' && d.aliasAssigned) break;
        if (d.aliasError) {
            throw new VercelError(`it's built but got no address: ${clean(d.aliasError.message)}`, { link });
        }
        if (d.readyState && d.readyState !== 'READY' && !WAITING.includes(d.readyState)) {
            throw new VercelError(`the deployment ended as ${d.readyState}`, { link });
        }
        await wait(link);
    }
    const url = await site();
    while (!(await answers(url))) await wait(link);
    return url;
}
