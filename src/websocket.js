import Pusher from 'pusher-js'

// Laravel broadcasts with fully-qualified class names unless broadcastAs() is defined
const EVENTS = {
  MessageSent: 'App\\Events\\MessageSent',
  MessageRead: 'App\\Events\\MessageRead',
  TypingStarted: 'App\\Events\\TypingStarted',
  AdminStatusChanged: 'App\\Events\\AdminStatusChanged',
  MessageTranslated: 'App\\Events\\MessageTranslated',
  ConversationUpdated: 'App\\Events\\ConversationUpdated'
}

export function createWebSocket(config) {
  const { apiUrl, wsKey, wsPort, forceTLS = false, authorizeChannel } = config

  const url = new URL(apiUrl)
  const wsHost = url.hostname

  let pusher = null
  let conversationChannel = null
  let siteChannel = null
  let connected = false
  let subscribed = false
  const listeners = {}

  function on(event, callback) {
    if (!listeners[event]) listeners[event] = []
    listeners[event].push(callback)
  }

  function emit(event, data) {
    if (listeners[event]) {
      listeners[event].forEach(cb => cb(data))
    }
  }

  // True only when conversation messages really arrive here; the widget polls otherwise
  function isConnected() {
    return connected && subscribed
  }

  function connect() {
    if (pusher) return

    pusher = new Pusher(wsKey, {
      wsHost,
      wsPort: wsPort || (forceTLS ? 443 : parseInt(url.port) || 80),
      wssPort: wsPort || 443,
      forceTLS,
      enabledTransports: ['ws'],
      disableStats: true,
      channelAuthorization: {
        customHandler: ({ socketId, channelName }, callback) => {
          authorizeChannel(channelName.replace('private-conversation.', ''), socketId, channelName)
            .then(data => callback(null, data))
            .catch(error => callback(error, null))
        }
      },
      cluster: 'mt1'
    })

    pusher.connection.bind('connected', () => {
      connected = true
      emit('connected')
    })
    pusher.connection.bind('disconnected', () => {
      connected = false
      emit('disconnected')
    })
    pusher.connection.bind('error', (err) => {
      connected = false
      emit('error', err)
    })
  }

  // Leaves only the conversation; the site channel keeps reporting the admin status
  function unsubscribeConversation() {
    if (conversationChannel) {
      conversationChannel.unbind_all()
      pusher?.unsubscribe(conversationChannel.name)
      conversationChannel = null
    }
    subscribed = false
  }

  function subscribeConversation(conversationId) {
    if (!pusher) connect()
    unsubscribeConversation()

    conversationChannel = pusher.subscribe(`private-conversation.${conversationId}`)
    conversationChannel.bind('pusher:subscription_succeeded', () => { subscribed = true })
    conversationChannel.bind('pusher:subscription_error', () => { subscribed = false })

    // Listen with Laravel's fully-qualified event names
    conversationChannel.bind(EVENTS.MessageSent, (data) => emit('message', data.message))
    conversationChannel.bind(EVENTS.MessageRead, (data) => emit('read', data))
    conversationChannel.bind(EVENTS.TypingStarted, (data) => emit('typing', data))

    conversationChannel.bind(EVENTS.MessageTranslated, (data) => emit('translated', data))
    conversationChannel.bind(EVENTS.ConversationUpdated, (data) => emit('conversation', data))

    // Also listen for short event names (in case broadcastAs() is used)
    conversationChannel.bind('MessageSent', (data) => emit('message', data.message))
    conversationChannel.bind('MessageRead', (data) => emit('read', data))
    conversationChannel.bind('TypingStarted', (data) => emit('typing', data))
    conversationChannel.bind('MessageTranslated', (data) => emit('translated', data))
    conversationChannel.bind('ConversationUpdated', (data) => emit('conversation', data))
  }

  function subscribeSite(siteId) {
    if (!pusher) connect()
    if (siteChannel) siteChannel.unbind_all()

    siteChannel = pusher.subscribe(`site.${siteId}`)
    siteChannel.bind(EVENTS.AdminStatusChanged, (data) => emit('adminStatus', data))
    siteChannel.bind('AdminStatusChanged', (data) => emit('adminStatus', data))
  }

  function disconnect() {
    unsubscribeConversation()
    if (siteChannel) {
      siteChannel.unbind_all()
      siteChannel = null
    }
    if (pusher) {
      pusher.disconnect()
      pusher = null
    }
    connected = false
  }

  return { on, connect, subscribeConversation, unsubscribeConversation, subscribeSite, disconnect, isConnected }
}
