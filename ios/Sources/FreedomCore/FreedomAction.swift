import Foundation

public struct FreedomAction: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let tool: String
    public let target: String
    public let parameters: [String: JSONValue]
    public let scopes: [String]
    public let risk: String
    public let expiresAt: String
    public let status: String
    public let createdAt: String
    public let approvedAt: String?
    public let completedAt: String?
    public let output: String?
    public let lastError: String?

    private enum CodingKeys: String, CodingKey {
        case id, tool, target, parameters, scopes, risk, expiresAt, status
        case createdAt, approvedAt, completedAt, output, lastError
    }
}

public enum JSONValue: Decodable, Equatable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let value = try? container.decode(Bool.self) { self = .bool(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else if let value = try? container.decode([String: JSONValue].self) { self = .object(value) }
        else if let value = try? container.decode([JSONValue].self) { self = .array(value) }
        else { throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value.") }
    }
}

public enum FreedomActionOperation: String, Equatable, Sendable {
    case approve
    case cancel
}
