import { operationFailureDetails } from '../../../shared/operation_failure_contract.js';

export async function responseAuthenticationRequired(response) {
  if (response.status === 401) return true;
  if (response.status === 403) {
    if (response.headers.get('www-authenticate')) return true;
    const body = await response.clone().json().catch(() => null);
    return ['auth_required', 'auth_failed', 'workbench_authentication_required'].includes(body?.error_code);
  }
  if (!response.ok || !/text\/html/i.test(response.headers.get('content-type') || '')) return false;
  try {
    const html = await response.clone().text();
    return /cloudflare[\s\S]{0,200}access|cdn-cgi\/access|<title>[^<]*(?:login|sign in)/i.test(html);
  } catch { return false; }
}

/** Keep HTTP classification stable and carry only the validated public explanation. */
export async function responseJson(response) {
  if (await responseAuthenticationRequired(response)) {
    const detail = await response.clone().json().catch(() => null);
    throw Object.assign(new Error(response.ok ? 'workbench_authentication_required' : `HTTP_${response.status}`), {
      failureDetail: operationFailureDetails(detail),
      status: response.status, code: 'workbench_authentication_required',
    });
  }
  if (response.ok) return response.json();
  const detail = /(?:application\/json|\+json)(?:\s*;|$)/i.test(response.headers.get('content-type') || '')
    ? await response.json().catch(() => null) : null;
  throw Object.assign(new Error(`HTTP_${response.status}`), {
    failureDetail: operationFailureDetails(detail),
  });
}
