FROM node:18

WORKDIR /app

# Copy package.json and package-lock.json
COPY package*.json ./

RUN npm install

# Copy the rest of the application code into /app
COPY . .

EXPOSE 3001
CMD ["npm", "run", "start"]
