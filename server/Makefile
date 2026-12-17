# Regenerates internal/grpc/pb from ../protocol/pano.proto.
# Needs protoc, protoc-gen-go and protoc-gen-go-grpc on PATH (see README).
.PHONY: proto test
proto:
	protoc -I ../protocol --go_out=. --go_opt=module=github.com/pano-playground/server \
		--go-grpc_out=. --go-grpc_opt=module=github.com/pano-playground/server ../protocol/pano.proto

test:
	go test -race ./...
