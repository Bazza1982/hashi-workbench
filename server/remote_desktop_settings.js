import express from 'express';

function publicSettings(installation) {
  const status=installation.status();
  return {
    ok:true,
    enabled:status.enabled,
    ready:status.ready,
    preparing:status.preparing,
    error_code:status.error_code,
    bound_instance:status.bound_instance,
    revision:status.revision,
    user_selected:status.user_selected,
  };
}

function invalidBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return true;
  const keys=Object.keys(body).sort();
  return keys.length !== 2
    || keys[0] !== 'enabled'
    || keys[1] !== 'expected_revision'
    || typeof body.enabled !== 'boolean'
    || !Number.isSafeInteger(body.expected_revision)
    || body.expected_revision < 0;
}

export function createRemoteDesktopSettingsRouter({
  installation,
  onDisabled = () => {},
}) {
  if (!installation) throw new TypeError('installation is required');
  const router=express.Router();

  router.get('/', (_req,res) => {
    res.set('Cache-Control','no-store, private').json(publicSettings(installation));
  });

  router.patch('/', express.json({ limit:'2kb', strict:true }), async (req,res) => {
    if (invalidBody(req.body)) {
      return res.status(400).set('Cache-Control','no-store').json({
        ok:false,
        error_code:'desktop_setting_invalid',
      });
    }
    try {
      installation.setEnabled(req.body.enabled,{ expectedRevision:req.body.expected_revision });
      if (req.body.enabled) {
        void installation.prepare({ force:true }).catch(() => {});
      } else {
        await onDisabled();
      }
      return res.set('Cache-Control','no-store, private').json(publicSettings(installation));
    } catch (error) {
      const status=[400,409,503].includes(error?.status) ? error.status : 500;
      const errorCode=/^desktop_[a-z0-9_]{1,80}$/.test(error?.code || '')
        ? error.code : 'desktop_setting_save_failed';
      return res.status(status).set('Cache-Control','no-store').json({
        ok:false,
        error_code:errorCode,
        ...(status === 409 ? { settings:publicSettings(installation) } : {}),
      });
    }
  });

  router.use((error,_req,res,next) => {
    if (!['entity.too.large','entity.parse.failed'].includes(error?.type)) return next(error);
    return res.status(error.type === 'entity.too.large' ? 413 : 400)
      .set('Cache-Control','no-store')
      .json({ ok:false,error_code:'desktop_setting_invalid' });
  });

  return router;
}
