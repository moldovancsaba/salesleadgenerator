import { MongoClient, type MongoClientOptions } from 'mongodb'

const uri = process.env.MONGODB_URI || ''

// compressors: the Atlas cluster's free tier allows 10 GB out per rolling
// 7 days, and lead documents are mostly text. zlib is built into the Node
// driver (no native package); driver and server agree on it at handshake,
// and the connection runs uncompressed if the server does not offer it.
export const MONGO_CLIENT_OPTIONS: MongoClientOptions = {
  maxPoolSize: 10,
  serverSelectionTimeoutMS: 5000,
  maxIdleTimeMS: 60000,
  compressors: ['zlib'],
}

const options = MONGO_CLIENT_OPTIONS

let client: MongoClient
let clientPromise: Promise<MongoClient>

if (uri) {
  // Cache _mongoClientPromise on globalThis in all environments (including
  // production serverless warm invocations) so concurrent cron/webhook/API
  // calls reuse a bounded pool rather than opening unbounded new clients.
  const globalWithMongo = globalThis as typeof globalThis & {
    _mongoClientPromise?: Promise<MongoClient>
  }

  if (!globalWithMongo._mongoClientPromise) {
    client = new MongoClient(uri, options)
    globalWithMongo._mongoClientPromise = client.connect()
  }

  clientPromise = globalWithMongo._mongoClientPromise
} else {
  // clientPromise is typed Promise<MongoClient> but actually resolves to null
  // here when MONGODB_URI is unset, so TypeScript can never catch a missing
  // guard. Every caller must check isMongoConfigured() / MONGODB_URI BEFORE
  // awaiting this promise.
  clientPromise = Promise.resolve(null as any)
}

export function isMongoConfigured(): boolean {
  return !!uri
}

export function getClientPromise(): Promise<MongoClient> {
  return clientPromise
}

export default clientPromise
