// WebKit can surface its own network diagnostic as pageerror even when the
// application's rejected fetch is caught, including navigation cancelling a
// request during the injected 503 outage. Match only a fault the test injected
// and an actual failed POST for that page/scope; every other error stays fatal.
export function createDraftDisconnectErrors(browserName, syncUrl) {
  let outage = null;
  const requests = new WeakMap();
  const failures = [];
  const errors = [];
  return {
    expectFault(scope, fault) {
      if (!['disconnect', 'unavailable'].includes(fault.mode)) throw new Error('Only an injected draft outage is expected');
      outage = { scope, fault };
    },
    request(request) {
      if (!outage?.fault.active || request.method() !== 'POST' || request.url() !== syncUrl) return;
      let scopes;
      try { scopes = request.postDataJSON()?.scopes; } catch { return; }
      if (scopes?.length && scopes.every(item => item.scope_token === outage.scope)) {
        requests.set(request, { ...outage, page: request.frame().page() });
      }
    },
    failed(request) {
      const injected = requests.get(request);
      if (injected) failures.push({ ...injected, url: request.url() });
    },
    pageError(page, error) {
      // Native WebKit diagnostics can arrive after recovery. Causality comes
      // from the failed request issued during the injected fault, not whether
      // the fault happens to remain active when the diagnostic is delivered.
      errors.push({ page, error, outage });
    },
    unexpected() {
      const available = [...failures];
      return errors.filter(({ page, error, outage: atError }) => {
        const match = browserName === 'webkit' && atError && available.findIndex(failure =>
          failure.page === page && failure.fault === atError.fault &&
          // WebKit's serialized Error name/message can split at the URL's
          // colon. Its first stack line retains the complete native message.
          (error.message === 'Fetch API cannot load ' + failure.url + ' due to access control checks.'
            || error.stack?.split('\n')[0] === 'Fetch API cannot load ' + failure.url + ' due to access control checks.'));
        if (typeof match === 'number' && match >= 0) { available.splice(match, 1); return false; }
        return true;
      }).map(({ page, error, outage: atError }) => JSON.stringify({
        message: error.message, stack: error.stack, injected_fault: atError?.fault.mode || null,
        matching_failures: failures.filter(failure => failure.page === page && failure.fault === atError?.fault).length,
        observed_failures: failures.length,
      }));
    },
  };
}
