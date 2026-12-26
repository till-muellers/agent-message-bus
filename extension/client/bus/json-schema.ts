/** The JSON-schema subset the bus server describes its tool parameters in (`GET /v1/tools`). */
export interface JsonSchema {
	type: string;
	description?: string;
	properties?: Record<string, JsonSchema>;
	required?: string[];
	additionalProperties?: boolean;
}
