import logger from '../config/logger';
import i18n from 'i18n';
import https from 'https';


export const sendSMS = params => {
  const { to, template, data } = params

  const message = i18n.__(`${template}.SMS`, data)
  const text = encodeURIComponent(message.replace(/&#x2F;/g, "/"))
  const options = {
    hostname: "www.smsgatewayhub.com",
    path: "/api/mt/SendSMS?APIKey=WXBkbrfNvE6rRbhZsoJo9w&senderid=CPEXEL&channel=2&DCS=0&flashsms=0&number="+to+"&text="+text+"&route=31",
    method: 'GET',
    headers: {
      'Content-Type': 'text/plain',
   }
   
  }
  const req = https.request(options, res => {
    res.on('data', d => {
      console.log('Response:', d.toString())
      process.stdout.write(d)
    })
  })

  req.on('error', error => {
    console.error(error)
    logger.error(error);
  })

  req.end()
};
