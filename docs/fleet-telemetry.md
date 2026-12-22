# Read Fleet telemetry in Operations

Open **Operations**, then **Fleet**. Fleet uses the same authorized overview read as Operations. A fresh server response is required before cached figures appear. If the latest refresh fails after a successful read, the panel dates the last successful report. A current access denial hides the report.

The D1 workload card shows recorded generation and export jobs, including the age of the oldest queued job when reported. A sample older than five minutes is labelled **Stale**. Cloudflare queue backlog and oldest-message age belong to the transport card. GPU slots, memory, leases and heartbeats belong to the worker capacity card. Both cards show **Unavailable** while those sources are absent. The storage card shows whether the D1 and R2 probes responded.

Tab along the Operations navigation to **Fleet**, then to **Refresh**. Activate either control with the keyboard or by touch. Refresh keeps focus on its button, and updated or stale report status is announced in text. These controls stay in Operations.

The browser fixture uses a local Super Admin grant and synthetic workload counts. It shows a stale D1 report, unavailable transport and capacity, and the responsive Operations layout. [Desktop 1440 × 900](evidence/fleet-telemetry/desktop.png) · [Phone 390 × 844](evidence/fleet-telemetry/phone.png)
