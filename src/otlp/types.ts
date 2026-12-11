/**
 * Minimal OTLP/HTTP JSON (protobuf JSON mapping) types for the subset we emit.
 * Spec: https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding
 *  - field names are lowerCamelCase
 *  - 64-bit integers (timeUnixNano, asInt) are decimal strings
 *  - attributes are KeyValue with a typed AnyValue
 */
export type OtlpAnyValue = { stringValue: string } | { boolValue: boolean } | { intValue: string } | { doubleValue: number }

export interface OtlpKeyValue {
  key: string
  value: OtlpAnyValue
}

export interface OtlpNumberDataPoint {
  attributes: OtlpKeyValue[]
  timeUnixNano: string
  asDouble?: number
  asInt?: string
}

export interface OtlpMetric {
  name: string
  description: string
  unit: string
  gauge: { dataPoints: OtlpNumberDataPoint[] }
}

export interface OtlpExportMetricsServiceRequest {
  resourceMetrics: Array<{
    resource: { attributes: OtlpKeyValue[] }
    scopeMetrics: Array<{
      scope: { name: string; version?: string }
      metrics: OtlpMetric[]
    }>
  }>
}
