---
"@celilo/e2e": minor
---

Let the `fw-isp` router simulator impersonate either supported ISP router.

The simulator now reads a `ROUTER_VENDOR_PREFIX` env var and emits/accepts the
matching TR-181 vendor extension parameters, so one simulator covers both the
GreenWave C4000XG (`X_GWS_Via` + the chipset-named `X_LANTIQ_COM_INTERFACE`) and
the Axon Networks Q1000K (`X_AXON_Via` + `X_AXON_INTERFACE`). Select it from a
test with the new `NetworkBuilder.axonRouter()`; the default is unchanged, so
existing suites see the GreenWave spelling exactly as before.
