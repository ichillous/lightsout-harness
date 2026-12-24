// Carrier adapters: the one place the ERP would call a shipping company.
//
// OFF unless BOTH are true: the owner saved the carrier's keys in the owner portal, AND the plant turned
// live calls on with ERP_CARRIER_LIVE=1. Without that, shipping keeps saving label files, as before.
//
// NOT VERIFIED against the live UPS API. The request below follows UPS's published OAuth (client
// credentials) and Shipping API shapes as best known, but it has never been run against UPS. Test it
// against UPS's test environment (CIE) with real test keys before you turn live calls on.
// The tests in this repo never call it.

export const UPS_VERIFIED = false;
const UPS_BASE = { test: 'https://wwwcie.ups.com', live: 'https://onlinetools.ups.com' };

/** Pure: the shipment request body UPS's Shipping API expects (best effort, not verified). */
export function buildUpsShipRequest({ shipment, shipper, accountNumber }) {
  const addr = (lines) => ({ AddressLine: (lines || []).slice(0, 3), CountryCode: 'US' });
  return {
    ShipmentRequest: {
      Request: { RequestOption: 'nonvalidate' },
      Shipment: {
        Description: `${shipment.so} ${shipment.shipment}`.slice(0, 35),
        Shipper: { Name: String(shipper.name || '').slice(0, 35), ShipperNumber: accountNumber, Address: addr(shipper.address) },
        ShipTo: { Name: String(shipment.customerName || '').slice(0, 35), Address: addr(shipment.shipTo) },
        PaymentInformation: { ShipmentCharge: { Type: '01', BillShipper: { AccountNumber: accountNumber } } },
        Service: { Code: '03' }, // UPS Ground
        Package: (shipment.packages && shipment.packages.length ? shipment.packages : [{ weightLb: 1 }]).map((p) => ({
          Packaging: { Code: '02' },
          PackageWeight: { UnitOfMeasurement: { Code: 'LBS' }, Weight: String(p.weightLb || p.weight || 1) }
        }))
      },
      LabelSpecification: { LabelImageFormat: { Code: 'ZPL' }, LabelStockSize: { Height: '6', Width: '4' } }
    }
  };
}

/**
 * The UPS adapter. getSecret(field) reads a saved key from the portal; it is only called inside
 * buyLabel, so keys never leave this function. fetchImpl defaults to the global fetch.
 */
export function createUpsAdapter({ getSecret, shipper, env = process.env, fetchImpl = globalThis.fetch }) {
  const base = env.ERP_CARRIER_TEST === '1' ? UPS_BASE.test : UPS_BASE.live;
  return {
    name: 'UPS',
    verified: UPS_VERIFIED,
    async buyLabel(shipment) {
      const id = getSecret('clientId');
      const secret = getSecret('clientSecret');
      const account = getSecret('accountNumber');
      if (!id || !secret || !account) throw new Error('UPS needs a client ID, client secret and shipper account number in the owner portal.');
      const tokenRes = await fetchImpl(`${base}/security/v1/oauth/token`, {
        method: 'POST',
        headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded', 'x-merchant-id': account },
        body: 'grant_type=client_credentials'
      });
      if (!tokenRes.ok) throw new Error(`UPS refused the sign-in (HTTP ${tokenRes.status}). Check the keys in the owner portal.`);
      const { access_token: token } = await tokenRes.json();
      const res = await fetchImpl(`${base}/api/shipments/v2409/ship`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', transId: shipment.shipment, transactionSrc: 'erp' },
        body: JSON.stringify(buildUpsShipRequest({ shipment, shipper, accountNumber: account }))
      });
      if (!res.ok) throw new Error(`UPS did not make the label (HTTP ${res.status}).`);
      const data = await res.json();
      const pkg = [].concat(data?.ShipmentResponse?.ShipmentResults?.PackageResults || [])[0] || {};
      return { tracking: pkg.TrackingNumber || null, zpl: pkg.ShippingLabel ? Buffer.from(pkg.ShippingLabel.GraphicImage || '', 'base64').toString('utf8') : null };
    }
  };
}

/**
 * What the ERP asks: is this carrier hooked up (keys saved), and may it be called live?
 * portal: the owner portal (or null). Returns { configured, live, adapter }.
 */
export function carrierStatus(portal, carrier, { env = process.env, shipper = {}, fetchImpl } = {}) {
  const name = String(carrier || '').toUpperCase();
  const configured = !!(portal && name === 'UPS' && portal.connectionDone('ups'));
  const live = configured && env.ERP_CARRIER_LIVE === '1';
  return {
    configured,
    live,
    adapter: live ? createUpsAdapter({ getSecret: (f) => portal.secretFor('ups', f), shipper, env, fetchImpl }) : null
  };
}
